"""Exercise the deployment adapters on an exported candidate and its replay data."""

import json
import shutil
import subprocess
import unittest
from pathlib import Path

from runtime import ROOT


def replay_inputs(case, run, raw):
    import torch
    from ports import resolve
    from wire import shape

    replay = json.loads(case.invoke("replay", "--input", raw, "--features", "--learner", run / "run.json"))
    obs = replay["features"][0] | replay["topology"]
    spec = replay["contract"]
    vertices = len(obs["nodes"]) // len(spec["layout"]["inputs"]["vertex"])
    obs.update(graph=[0] * vertices, sizes=[vertices])
    counts = dict(boards=1, vertices=vertices, edges=len(obs.get("sources", [])))
    return tuple(torch.tensor(obs[p["name"]], dtype=getattr(torch, p["dtype"])).reshape(shape(p, counts))
                 for p in resolve(spec)["inputs"])


def check_transport(case, folder, positions):
    import torch
    from portable import probe
    from ports import OUTPUTS, input_names, resolve
    from serve import Portable, PyTorch

    path = folder / "candidate.onnx"
    train = PyTorch((folder / "candidate.pt").read_bytes(), "cpu")
    match = Portable(path.read_bytes(), "cpu")
    spec = train.spec
    case.assertEqual(match.spec, spec)

    def compare(expected, actual):
        for x, y in zip(expected, actual, strict=True):
            torch.testing.assert_close(x, y, rtol=1e-4, atol=2e-5)

    probes = [probe(spec, (1,)), *positions, probe(spec, (4, 1, 3))]
    browser = []
    for inputs in probes:
        arrays = [t.numpy() for t in inputs]
        expected = [torch.from_numpy(t) for t in train.forward(arrays)]
        compare(expected, [torch.from_numpy(t) for t in match.forward(arrays)])
        if "grid" not in spec or len(inputs[1]) == 1:
            obs = {key: t.flatten().tolist() for key, t in zip(input_names(spec), inputs, strict=True)}
            browser.append((obs, expected))

    with case.subTest(backend="onnxruntime-web"):
        if not shutil.which("node") or not (ROOT / "node_modules/onnxruntime-web").exists():
            raise unittest.SkipTest("The browser transport check requires Node and npm ci")
        inputs = [p for p in resolve(spec)["inputs"] if p["name"] in match.keys]
        payload = {"inputs": inputs, "positions": [p for p, _ in browser]}
        reply = subprocess.run(["node", "--experimental-transform-types", Path(__file__).with_suffix(".mjs"), path],
                               input=json.dumps(payload), stdout=subprocess.PIPE, text=True, check=True)
        for (_, expected), raw in zip(browser, json.loads(reply.stdout), strict=True):
            # JSON drops the float type for whole numbers, including Othello's zero pass logits.
            result = [torch.tensor(raw[k], dtype=t.dtype).reshape_as(t)
                      for k, t in zip(OUTPUTS, expected, strict=True)]
            compare(expected, result)
