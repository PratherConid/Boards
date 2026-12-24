"""Export a self-contained inference graph and check its dynamic dimensions."""

import json
from pathlib import Path

import numpy as np
import onnx
import onnxruntime as ort
import torch

from networks import Inference
from ports import grid_shape, input_names, inputs as input_ports, ordered, output_names


def sample(inputs, counts=(3, 5)):
    """A path in each component, with no edges for singletons."""
    generator = torch.Generator().manual_seed(13)
    sizes = torch.tensor(counts, dtype=torch.int64)
    owners = torch.arange(len(counts)).repeat_interleave(sizes)
    left = (owners[1:] == owners[:-1]).nonzero().flatten()
    sources = torch.cat([left, left + 1])
    targets = torch.cat([left + 1, left])
    degree = torch.bincount(targets, minlength=sum(counts))
    return ordered(False,
                   nodes=torch.randn(len(owners), len(inputs["vertex"]), generator=generator),
                   context=torch.randn(len(counts), len(inputs["global"]), generator=generator),
                   sources=sources, targets=targets, degree=degree.float()[:, None],
                   graph=owners, sizes=sizes.float()[:, None])


def probe(spec, counts=(3, 5)):
    inputs = spec["layout"]["inputs"]
    if "grid" not in spec:
        return sample(inputs, counts)
    generator = torch.Generator().manual_seed(13)
    cells, channels = grid_shape(spec["grid"])
    slots = torch.cat([torch.randperm(cells, generator=generator)[:k] + b * cells
                       for b, k in enumerate(counts)])
    geometry = torch.zeros(len(counts) * cells, channels)
    geometry[slots, 0] = 1.
    return ordered(True,
                   nodes=torch.randn(len(slots), len(inputs["vertex"]), generator=generator),
                   context=torch.randn(len(counts), len(inputs["global"]), generator=generator),
                   slots=slots, geometry=geometry.reshape(len(counts), cells, channels))


def verify(path: Path, network: Inference, spec: dict, metadata: dict, example=None):
    opts = ort.SessionOptions()
    opts.intra_op_num_threads = opts.inter_op_num_threads = 1
    session = ort.InferenceSession(str(path), opts, providers=["CPUExecutionProvider"])
    if session.get_modelmeta().custom_metadata_map != metadata:
        raise ValueError("Exported ONNX metadata differs from the saved model definition")
    probes = [probe(spec, shape) for shape in [(1,), (4,), (2, 9, 1), (1, 1)]]
    if example is not None:
        probes.append(example)
    for inputs in probes:
        feeds = {key: x.numpy() for key, x in zip(input_names(spec), inputs, strict=True)}
        actual = session.run(list(output_names(spec)), {i.name: feeds[i.name] for i in session.get_inputs()})
        with torch.no_grad():
            expected = network(*inputs)
        for x, y in zip(actual, expected, strict=True):
            np.testing.assert_allclose(x, y.numpy(), rtol=1e-4, atol=2e-5, equal_nan=False)


def export(path: Path, model: torch.nn.Module, spec: dict, example=None, *, training=None):
    """Pass a CPU copy of the candidate. Validation must precede publication."""
    network = Inference(model).eval()
    dimensions = {axis: torch.export.Dim(axis, min=0 if axis == "edges" else 1)
                  for axis in ("vertices", "boards", "edges")}
    axes = [dimensions[p["axis"]] for p in input_ports("grid" in spec)]
    program = torch.onnx.export(
        network, probe(spec), dynamo=True, opset_version=18, verbose=False,
        input_names=input_names(spec), output_names=output_names(spec),
        dynamic_shapes=(tuple({0: axis} for axis in axes),),
    )
    graph = program.model_proto
    metadata = {"boards": json.dumps(spec, allow_nan=False)}
    if training is not None:
        metadata["boards.training"] = json.dumps(training, allow_nan=False)
    onnx.helper.set_model_props(graph, metadata)
    onnx.checker.check_model(graph)
    onnx.save(graph, path)
    verify(path, network, spec, metadata, example)
