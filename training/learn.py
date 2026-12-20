"""Local neural API. The Rust client owns the session and all artifact destinations."""

import argparse
import json
import platform
import struct
import sys

from runtime import bootstrap

if __name__ == "__main__":
    bootstrap()

import numpy
import onnx
import onnxruntime
import onnxscript
import torch

from architectures import resolve as architecture
from batches import Batch
from optimizer import Learner, OPTIMIZER, load
from ports import resolve
from wire import read_batch, write


def versions():
    return {"python": platform.python_version(), "numpy": numpy.__version__, "torch": str(torch.__version__),
            "onnx": onnx.__version__, "onnxruntime": onnxruntime.__version__, "onnxscript": onnxscript.__version__}


class Session:
    def __init__(self, device, source):
        self.device = device
        self.source = source
        self.learner = None
        self.pending_weights = None

    def read(self, counts, *, supervised):
        inputs = self.ports["inputs"]
        ports = inputs + self.ports["supervision"] if supervised else inputs
        arrays = read_batch(self.source, ports, counts)
        if not supervised:
            return tuple(torch.from_numpy(a) for a in arrays)
        tensors = {p["name"]: torch.from_numpy(a).to(self.device)
                   for p, a in zip(ports, arrays, strict=True)}
        features = {p["name"]: tensors.pop(p["name"]) for p in inputs}
        return Batch(features, tensors)

    def call(self, op, **args):
        if op == "resolve":
            return architecture(**args)
        if op == "create":
            if self.learner is not None:
                raise ValueError("Learner already created")
            self.ports = resolve(args["spec"], training=True)
            self.learner = Learner(device=self.device, **args)
            return self.ports
        learner = self.learner
        if learner is None:
            raise ValueError("Create a learner first")
        if op == "read_weights":
            # Hold the tensors while the caller checks the artifact metadata.
            artifact = load(**args)
            self.pending_weights = artifact.pop("weights")
            return artifact
        if op == "apply_weights":
            weights, self.pending_weights = self.pending_weights, None
            return learner.apply_weights(weights)
        if op == "restore":
            return learner.restore(**args)
        if op == "save_state":
            return learner.save_state(**args)
        if op == "freeze":
            return learner.freeze(**args)
        if op == "metrics":
            return learner.metrics()
        if op == "train_step":
            return learner.train_step(self.read(args.pop("counts"), supervised=True), **args)
        if op == "evaluate":
            return learner.evaluate(self.read(args.pop("counts"), supervised=True), **args)
        if op == "export":
            kind = args.pop("format")
            if kind == "onnx":
                args["inputs"] = self.read(args.pop("counts"), supervised=False)
            elif kind != "pt":
                raise ValueError(f"Unknown export format {kind}")
            return learner.export(**args)
        raise ValueError(f"Unknown learner operation {op}")


def serve(device, source, sink):
    session = Session(device, source)
    hello = {"protocol": "boards-learner-v1", "device": device, "versions": versions(), "optimizer": OPTIMIZER}
    write(sink, json.dumps(hello).encode())
    while header := source.read(8):
        size, = struct.unpack("<Q", header)
        try:
            request = json.loads(source.read(size))
            result = session.call(**request)
            reply = json.dumps({"result": result}, allow_nan=False).encode()
        except Exception as error:
            # A failed update cannot safely be reissued against the same session.
            write(sink, json.dumps({"error": f"{type(error).__name__}: {error}"}).encode())
            return
        write(sink, reply)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--device", choices=("cpu", "cuda"), required=True)
    # Libraries may print during export. Reserve the original stream for framed replies.
    pipe = sys.stdout.buffer
    sys.stdout = sys.stderr
    serve(parser.parse_args().device, sys.stdin.buffer, pipe)
