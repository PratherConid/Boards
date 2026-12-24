"""Resident inference worker for the server and boards-ai. Stdout is a binary pipe."""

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


class Portable:
    """Run an exported ONNX network without importing the training stack."""

    def __init__(self, data: bytes, device: str, *, disable_tf32=False):
        import onnxruntime as ort
        ort.disable_telemetry_events()
        opts = ort.SessionOptions()
        opts.intra_op_num_threads = opts.inter_op_num_threads = 1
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
        self.session = ort.InferenceSession(data, opts, providers=[(provider, options)])
        self.session.disable_fallback()
        if self.session.get_providers()[0] != provider:
            raise ValueError(f"Failed to activate {provider}")
        actual = self.session.get_provider_options()[provider]
        if any(int(actual[key]) != value for key, value in options.items()):
            raise ValueError(f"Failed to activate {device} with options {options}")
        self.keys = [i.name for i in self.session.get_inputs()]
        self.spec = json.loads(self.session.get_modelmeta().custom_metadata_map["boards"])
        self.outputs = list(output_names(self.spec))

    def forward(self, inputs):
        table = dict(zip(input_names(self.spec), inputs, strict=True))
        return self.session.run(self.outputs, {key: table[key] for key in self.keys})


def serve(path: Path | None, device: str, *, disable_tf32=False):
    source, sink = sys.stdin.buffer, sys.stdout.buffer
    if path is None:
        size, = struct.unpack("<Q", source.read(8))
        data = source.read(size)
        if len(data) != size:
            raise EOFError("Incomplete ONNX model")
    else:
        data = path.read_bytes()
    # Provider initializers can print diagnostics. Keep stdout framed even
    # on a missing CUDA library or a rejected device.
    with redirect_stdout(sys.stderr):
        if path is None or path.suffix == ".onnx":
            runtime = Portable(data, device, disable_tf32=disable_tf32)
        else:
            configure_torch()
            runtime = PyTorch(data, device)
    ports = resolve(runtime.spec)
    manifest = {
        "ports": ports,
        "protocol": "boards-batch-v2",
        "spec": runtime.spec,
        "runtime": type(runtime).__name__,
        "device": device,
    }
    del data
    write(sink, json.dumps(manifest, allow_nan=False).encode())
    while header := source.read(24):
        counts = dict(zip(("boards", "vertices", "edges"), struct.unpack("<QQQ", header)))
        batch = read_batch(source, ports["inputs"], counts)
        output = runtime.forward(batch)
        for array, port in zip(output, ports["outputs"], strict=True):
            if array.shape != shape(port, counts) or array.dtype != np.dtype(port["dtype"]):
                raise ValueError(f"Wrong output tensor {array.shape}, {array.dtype}")
        write(sink, b"".join(array.astype("<f4", copy=False).tobytes() for array in output))


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    model = parser.add_mutually_exclusive_group(required=True)
    model.add_argument("model", type=Path, nargs="?")
    model.add_argument("--onnx-stdin", action="store_true")
    parser.add_argument("--device", required=True)
    parser.add_argument("--disable-tf32", action="store_true")
    args = parser.parse_args()
    serve(args.model, args.device, disable_tf32=args.disable_tf32)
