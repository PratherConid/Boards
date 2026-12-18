"""Shared tensor order, types and dynamic axes for training and inference."""

import json
from math import prod
from pathlib import Path

_SCHEMA = json.loads((Path(__file__).resolve().parents[1] / "src/ai/tensors.json").read_text())
OUTPUTS = tuple(p["name"] for p in _SCHEMA["outputs"])


def inputs(grid):
    return _SCHEMA["common"] + _SCHEMA["grid" if grid else "graph"]


def input_names(spec):
    return tuple(p["name"] for p in inputs("grid" in spec))


def ordered(grid, **tensors):
    return tuple(tensors[p["name"]] for p in inputs(grid))


def grid_shape(grid):
    sides = grid["sideLens"]
    return prod(sides), 1 + grid["connPx"] ** len(sides)


def resolve(spec):
    widths = {k: len(v) for k, v in spec["layout"].items()}
    if "grid" in spec:
        widths["cells"], widths["channels"] = grid_shape(spec["grid"])

    def port(p):
        return {"optional": False, **p, "dims": [widths[d] if isinstance(d, str) else d for d in p["dims"]]}

    return {"inputs": list(map(port, inputs("grid" in spec))),
            "outputs": list(map(port, _SCHEMA["outputs"]))}
