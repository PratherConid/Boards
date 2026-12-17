"""Export a self-contained inference graph and check its dynamic dimensions."""

import json
from pathlib import Path

import numpy as np
import onnx
import onnxruntime as ort
import torch

from networks import Inference
from runtime import INPUTS, OUTPUTS


def sample(layout, counts=(3, 5)):
    """A path in each component, with no edges for singletons."""
    generator = torch.Generator().manual_seed(13)
    sizes = torch.tensor(counts, dtype=torch.int64)
    owners = torch.arange(len(counts)).repeat_interleave(sizes)
    left = (owners[1:] == owners[:-1]).nonzero().flatten()
    sources = torch.cat([left, left + 1])
    targets = torch.cat([left + 1, left])
    degree = torch.bincount(targets, minlength=sum(counts))
    return (
        torch.randn(len(owners), len(layout["vertex"]), generator=generator),
        torch.randn(len(counts), len(layout["global"]), generator=generator),
        sources, targets, degree.float()[:, None], owners, sizes.float()[:, None],
    )


def verify(path: Path, network: Inference, layout: dict, example=None):
    opts = ort.SessionOptions()
    opts.intra_op_num_threads = opts.inter_op_num_threads = 1
    session = ort.InferenceSession(str(path), opts, providers=["CPUExecutionProvider"])
    probes = [sample(layout, shape) for shape in [(1,), (4,), (2, 9, 1), (1, 1)]]
    if example is not None:
        probes.append(example)
    for inputs in probes:
        feeds = {key: x.numpy() for key, x in zip(INPUTS, inputs)}
        actual = session.run(list(OUTPUTS), {i.name: feeds[i.name] for i in session.get_inputs()})
        with torch.no_grad():
            expected = network(*inputs)
        for x, y in zip(actual, expected, strict=True):
            np.testing.assert_allclose(x, y.numpy(), rtol=1e-4, atol=2e-5, equal_nan=False)


def export(path: Path, model: torch.nn.Module, spec: dict, example=None):
    """Pass a CPU copy of the candidate. Validation must precede publication."""
    network = Inference(model).eval()
    vertices = torch.export.Dim("vertices", min=1)
    boards = torch.export.Dim("boards", min=1)
    edges = torch.export.Dim("edges", min=0)
    axes = (vertices, boards, edges, edges, vertices, vertices, boards)
    program = torch.onnx.export(
        network, sample(spec["layout"]), dynamo=True, opset_version=18, verbose=False,
        input_names=INPUTS, output_names=OUTPUTS,
        dynamic_shapes=tuple({0: axis} for axis in axes),
    )
    graph = program.model_proto
    onnx.helper.set_model_props(graph, {"boards": json.dumps(spec, allow_nan=False)})
    onnx.checker.check_model(graph)
    onnx.save(graph, path)
    verify(path, network, spec["layout"], example)
