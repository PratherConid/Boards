"""Local neural API. The Rust client owns the session and all artifact destinations."""

import argparse
import json
import struct
import sys

from runtime import bootstrap

if __name__ == "__main__":
    bootstrap()

import torch

from architectures import resolve as architecture
from batches import Batch
from grid_transform import transform_grid
from optimizer import Learner, load
from ports import resolve
from wire import read_batch, write


class Session:
    def __init__(self, device, source):
        self.device = device
        self.source = source
        self.learner = None
        self.pending_weights = None

    def read(self, counts, policy_sizes=None, *, grid_transforms=()):
        inputs = self.ports["inputs"]
        ports = inputs if policy_sizes is None else inputs + self.supervision
        arrays = read_batch(self.source, ports, counts)
        if policy_sizes is None:
            return tuple(torch.from_numpy(a) for a in arrays)
        tensors = {p["name"]: torch.from_numpy(a).to(self.device)
                   for p, a in zip(ports, arrays, strict=True)}
        features = {p["name"]: tensors.pop(p["name"]) for p in inputs}
        if grid_transforms:
            features = transform_grid(features, self.learner.spec["grid"], grid_transforms)
        return Batch(features, tensors, policy_sizes)

    def call(self, op, **args):
        if op == "resolve":
            return architecture(**args)
        if op == "create":
            if self.learner is not None:
                raise ValueError("Learner already created")
            self.ports = resolve(args["spec"])
            # The native runner owns label selection and wire order.
            self.supervision = args.pop("supervision")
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
        if op == "metrics":
            return learner.metrics(**args)
        if op == "train_step":
            batch = self.read(args.pop("counts"), args.pop("policy_sizes"), grid_transforms=args.pop("grid_transforms"))
            return learner.train_step(batch, **args)
        if op == "evaluate":
            return learner.evaluate(self.read(args.pop("counts"), args.pop("policy_sizes")), **args)
        if op == "export":
            kind = args.pop("format")
            if kind == "onnx":
                args["inputs"] = self.read(args.pop("counts"))
            elif kind != "pt":
                raise ValueError(f"Unknown export format {kind}")
            return learner.export(**args)
        raise ValueError(f"Unknown learner operation {op}")


def serve(device, source, sink):
    session = Session(device, source)
    hello = {"protocol": "boards-learner-v2", "device": device,
             "cudaDevices": torch.cuda.device_count() if device == "cuda" else 0}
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
