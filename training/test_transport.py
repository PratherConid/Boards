"""Run existing replay fixtures through the training, match and client adapters."""

import io
import json
import shutil
import subprocess
import unittest
from pathlib import Path

from runtime import ROOT


def check_transport(case, path, model, spec, rows):
    import torch
    from batches import Batch
    from portable import probe
    from ports import OUTPUTS, input_names, resolve
    from serve import Portable, PyTorch

    weights = io.BytesIO()
    torch.save({"spec": spec, "weights": model.state_dict()}, weights)
    train = PyTorch(weights.getvalue(), "cpu")
    match = Portable(path.read_bytes(), "cpu")
    case.assertEqual(match.spec, spec)
    extras = len(spec["layout"]["extras"])
    positions = []

    def compare(expected, actual, batch):
        for x, y in zip(expected, actual, strict=True):
            torch.testing.assert_close(x, y, rtol=1e-4, atol=2e-5)
        if batch:
            torch.testing.assert_close(batch.log_probs(expected).exp(), batch.log_probs(actual).exp(),
                                       rtol=1e-4, atol=2e-5)

    def check(inputs, batch=None, browser=False):
        arrays = [t.numpy() for t in inputs]
        expected = [torch.from_numpy(t) for t in train.forward(arrays)]
        compare(expected, [torch.from_numpy(t) for t in match.forward(arrays)], batch)
        if browser:
            position = {key: t.flatten().tolist() for key, t in zip(input_names(spec), inputs, strict=True)}
            positions.append((position, expected, batch))

    check(probe(spec, (1,)), browser=True)
    for row in rows:
        single = Batch([row], extras, "cpu")
        check(single.inputs, single, browser=True)
    for order in (rows, rows[::-1]):
        batch = Batch(order, extras, "cpu")
        check(batch.inputs, batch, browser="grid" not in spec)

    with case.subTest(backend="onnxruntime-web"):
        if not shutil.which("node") or not (ROOT / "node_modules/onnxruntime-web").exists():
            raise unittest.SkipTest("The browser transport check requires Node and npm ci")
        inputs = [p for p in resolve(spec)["inputs"] if p["name"] in match.keys]
        payload = {"inputs": inputs, "positions": [p for p, _, _ in positions]}
        reply = subprocess.run(["node", "--experimental-transform-types", Path(__file__).with_suffix(".mjs"), path],
                               input=json.dumps(payload), stdout=subprocess.PIPE, text=True, check=True)
        for (_, expected, batch), raw in zip(positions, json.loads(reply.stdout), strict=True):
            result = [torch.tensor(raw[k]).reshape_as(t) for k, t in zip(OUTPUTS, expected, strict=True)]
            compare(expected, result, batch)
