"""Resident inference worker for boards-ai. Standard output is a binary pipe."""

import argparse
import hashlib
import io
import json
import struct
import sys
from pathlib import Path

from math import prod

from runtime import configure, configure_torch
from ports import OUTPUTS, input_names, resolve

if __name__ == "__main__":
    configure()

import numpy as np


class PyTorch:
    def __init__(self, data: bytes, device: str):
        import torch
        from architectures import create_model
        from networks import Inference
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
    """Run the actual deployment export during promotion matches."""

    def __init__(self, data: bytes, device: str):
        import onnxruntime as ort
        opts = ort.SessionOptions()
        opts.intra_op_num_threads = opts.inter_op_num_threads = 1
        provider = "CUDAExecutionProvider" if device == "cuda" else "CPUExecutionProvider"
        if provider not in ort.get_available_providers():
            raise ValueError(f"{provider} unavailable. Choose a supported ONNX device.")
        self.session = ort.InferenceSession(data, opts, providers=[provider])
        if self.session.get_providers()[0] != provider:
            raise ValueError(f"Failed to activate {provider}")
        self.keys = [i.name for i in self.session.get_inputs()]
        self.spec = json.loads(self.session.get_modelmeta().custom_metadata_map["boards"])

    def forward(self, inputs):
        table = dict(zip(input_names(self.spec), inputs, strict=True))
        return self.session.run(list(OUTPUTS), {key: table[key] for key in self.keys})


def shape(port, counts):
    return (counts[port["axis"]], *port["dims"])


def read_batch(stream, ports, counts):
    # One contiguous payload. Optional model ports are still sent on the wire.
    arrays = [(shape(p, counts), np.dtype(p["dtype"]).newbyteorder("<")) for p in ports]
    data = bytearray(sum(prod(dims) * dtype.itemsize for dims, dtype in arrays))
    if stream.readinto(data) != len(data):
        raise EOFError("Incomplete tensor payload")
    result, offset = [], 0
    for dims, dtype in arrays:
        array = np.ndarray(dims, dtype, buffer=data, offset=offset)
        result.append(array)
        offset += array.nbytes
    return result


def write(stream, data):
    stream.write(struct.pack("<Q", len(data)))
    stream.write(data)
    stream.flush()


def serve(path: Path, device: str):
    data = path.read_bytes()
    backend = Portable if path.suffix == ".onnx" else PyTorch
    runtime = backend(data, device)
    ports = resolve(runtime.spec)
    manifest = {
        "ports": ports,
        "protocol": "boards-batch-v2",
        "digest": hashlib.sha256(data).hexdigest(),
        "spec": runtime.spec,
        "runtime": backend.__name__,
        "device": device,
    }
    del data
    source, sink = sys.stdin.buffer, sys.stdout.buffer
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
    parser.add_argument("model", type=Path)
    parser.add_argument("--device", choices=("cpu", "cuda"), required=True)
    args = parser.parse_args()
    if args.model.suffix != ".onnx":
        configure_torch()
    serve(args.model, args.device)
