"""Resident inference worker for boards-ai. Standard output is a binary pipe."""

import argparse
import hashlib
import io
import json
import struct
import sys
from pathlib import Path

from runtime import OUTPUTS, configure, configure_torch, grid_shape, input_names

configure()

import numpy as np


class PyTorch:
    def __init__(self, data: bytes, device: str):
        configure_torch()
        import torch
        from networks import Inference, create_model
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


def read_batch(stream, spec, boards, vertices, edges):
    # A single read per payload. Every tensor is little-endian and contiguous.
    v = len(spec["layout"]["vertex"])
    g = len(spec["layout"]["global"])
    n_floats = vertices * v + boards * g
    if "grid" in spec:
        if edges:
            raise ValueError("A grid batch cannot contain explicit edges")
        cells, channels = grid_shape(spec["grid"])
        n_floats += boards * cells * channels
    else:
        n_floats += vertices + boards
    n_bytes = 4 * n_floats + 8 * (2 * edges + vertices)
    data = bytearray(n_bytes)
    if stream.readinto(data) != n_bytes:
        raise EOFError("Incomplete tensor payload")
    offset = 0

    def take(dtype, count):
        nonlocal offset
        x = np.frombuffer(data, dtype=dtype, count=count, offset=offset)
        offset += x.nbytes
        return x

    sources = take("<i8", edges)
    targets = take("<i8", edges)
    indices = take("<i8", vertices)
    nodes = take("<f4", vertices * v).reshape(vertices, v)
    context = take("<f4", boards * g).reshape(boards, g)
    if "grid" in spec:
        geometry = take("<f4", boards * cells * channels).reshape(boards, cells, channels)
        return nodes, context, indices, geometry
    degree = take("<f4", vertices).reshape(vertices, 1)
    sizes = take("<f4", boards).reshape(boards, 1)
    return nodes, context, sources, targets, degree, indices, sizes


def write(stream, data):
    stream.write(struct.pack("<Q", len(data)))
    stream.write(data)
    stream.flush()


def serve(path: Path, device: str):
    data = path.read_bytes()
    backend = Portable if path.suffix == ".onnx" else PyTorch
    runtime = backend(data, device)
    manifest = {
        "protocol": "boards-batch-v1",
        "digest": hashlib.sha256(data).hexdigest(),
        "spec": runtime.spec,
        "runtime": backend.__name__,
        "device": device,
    }
    del data
    source, sink = sys.stdin.buffer, sys.stdout.buffer
    write(sink, json.dumps(manifest, allow_nan=False).encode())
    layout = runtime.spec["layout"]
    while header := source.read(24):
        count, vertices, edges = struct.unpack("<QQQ", header)
        batch = read_batch(source, runtime.spec, count, vertices, edges)
        output = runtime.forward(batch)
        shapes = ((vertices,), (count, len(layout["extras"])), (count, len(layout["values"])))
        for array, shape in zip(output, shapes, strict=True):
            if array.shape != shape or array.dtype != np.float32:
                raise ValueError(f"Wrong output tensor {array.shape}, {array.dtype}")
        write(sink, b"".join(array.astype("<f4", copy=False).tobytes() for array in output))


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("model", type=Path)
    parser.add_argument("--device", choices=("cpu", "cuda"), required=True)
    args = parser.parse_args()
    serve(args.model, args.device)
