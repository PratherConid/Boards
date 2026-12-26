"""Shared inference adapters and the single-checkpoint boards-ai worker."""

import argparse
import io
import json
import struct
import sys
from contextlib import redirect_stdout
from pathlib import Path

from runtime import configure, configure_torch
from ports import input_names, output_names, resolve

if __name__ == "__main__":
    configure()

import numpy as np
from wire import read_batch, shape, write

BATCH = struct.Struct("<QQQ")


def cuda_index(device: str) -> int | None:
    if device == "cpu":
        return None
    if device == "cuda":
        return 0
    kind, _, index = device.partition(":")
    if kind != "cuda" or not index.isdecimal():
        raise ValueError(f"Invalid inference device {device!r}")
    return int(index)


class PyTorch:
    def __init__(self, data: bytes, device: str):
        import torch
        from architectures import create_model
        from networks import Inference
        index = cuda_index(device)
        if index is not None:
            if index >= torch.cuda.device_count():
                raise ValueError(f"CUDA device {index} is not visible")
            torch.cuda.set_device(index)
        self.device = device
        bundle = torch.load(io.BytesIO(data), weights_only=True, map_location="cpu")
        self.spec = bundle["spec"]
        model = create_model(self.spec)
        model.load_state_dict(bundle["weights"])
        self.network = Inference(model).to(device).eval()

    def forward(self, inputs):
        import torch
        with torch.inference_mode():
            tensors = [torch.from_numpy(x).to(self.device) for x in inputs]
            return [y.cpu().numpy() for y in self.network(*tensors)]


class OnnxRuntime:
    """One provider configuration per process, shared by all its sessions."""

    def __init__(self, device: str, *, disable_tf32=False, concurrent=False):
        import onnxruntime as ort
        ort.disable_telemetry_events()
        index = cuda_index(device)
        provider = "CUDAExecutionProvider" if index is not None else "CPUExecutionProvider"
        if provider not in ort.get_available_providers():
            raise ValueError(f"{provider} unavailable. Choose a supported ONNX device.")
        if index is not None:
            # ORT warns even for ordinary CPU shape operations on CUDA.
            # Keep errors and check the actual provider and options below.
            ort.set_default_logger_severity(3)
            ort.preload_dlls()
        options = {"device_id": index} if index is not None else {}
        if index is not None and disable_tf32:
            options["use_tf32"] = 0
        if index is not None and concurrent:
            # A session shares temporary GPU allocations across callers.
            # Keep their kernels ordered on one stream per session.
            options["use_ep_level_unified_stream"] = 1
        self.ort = ort
        self.device = device
        self.provider = provider
        self.options = options

    def load(self, data: bytes):
        opts = self.ort.SessionOptions()
        opts.intra_op_num_threads = opts.inter_op_num_threads = 1
        session = self.ort.InferenceSession(data, opts, providers=[(self.provider, self.options)])
        session.disable_fallback()
        if session.get_providers()[0] != self.provider:
            raise ValueError(f"Failed to activate {self.provider}")
        actual = session.get_provider_options()[self.provider]
        if any(int(actual[key]) != value for key, value in self.options.items()):
            raise ValueError(f"Failed to activate {self.device} with options {self.options}")
        return Portable(session)


class Portable:
    """Run an exported ONNX network without importing the training stack."""

    def __init__(self, session):
        self.session = session
        self.keys = [i.name for i in session.get_inputs()]
        self.spec = json.loads(session.get_modelmeta().custom_metadata_map["boards"])
        self.outputs = list(output_names(self.spec))

    def forward(self, inputs):
        table = dict(zip(input_names(self.spec), inputs, strict=True))
        return self.session.run(self.outputs, {key: table[key] for key in self.keys})


class BatchModel:
    """The runner and server use the same model description and binary tensors."""

    def __init__(self, runtime, device):
        self.runtime = runtime
        self.ports = resolve(runtime.spec)
        self.device = device

    def manifest(self):
        return json.dumps({
            "ports": self.ports,
            "protocol": "boards-batch-v2",
            "spec": self.runtime.spec,
            "runtime": type(self.runtime).__name__,
            "device": self.device,
        }, allow_nan=False).encode()

    def evaluate(self, source):
        counts = dict(zip(("boards", "vertices", "edges"), BATCH.unpack(source.read(BATCH.size))))
        batch = read_batch(source, self.ports["inputs"], counts)
        output = self.runtime.forward(batch)
        for array, port in zip(output, self.ports["outputs"], strict=True):
            if array.shape != shape(port, counts) or array.dtype != np.dtype(port["dtype"]):
                raise ValueError(f"Wrong output tensor {array.shape}, {array.dtype}")
        return b"".join(array.astype("<f4", copy=False).tobytes() for array in output)


def serve(path: Path, device: str):
    source, sink = sys.stdin.buffer, sys.stdout.buffer
    with redirect_stdout(sys.stderr):
        if path.suffix == ".onnx":
            runtime = OnnxRuntime(device).load(path.read_bytes())
        else:
            configure_torch()
            runtime = PyTorch(path.read_bytes(), device)
    model = BatchModel(runtime, device)
    write(sink, model.manifest())
    while source.peek(1):
        write(sink, model.evaluate(source))


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("model", type=Path)
    parser.add_argument("--device", required=True)
    args = parser.parse_args()
    serve(args.model, args.device)
