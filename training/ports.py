"""Shared tensor order, types and dynamic axes for training and inference."""

import json
from math import prod
from pathlib import Path

_SCHEMA = json.loads((Path(__file__).resolve().parents[1] / "src/ai/tensors.json").read_text())
HORIZONS = tuple(name for name, _ in _SCHEMA["horizons"])


def inputs(grid):
    specific = _SCHEMA["grid"] if grid else _SCHEMA["graph"] + _SCHEMA["membership"]
    return _SCHEMA["common"] + specific


def input_names(spec):
    return tuple(p["name"] for p in inputs("grid" in spec))


def output_names(spec):
    return tuple(p["name"] for p in resolve(spec)["outputs"])


def ordered(grid, **tensors):
    return tuple(tensors[p["name"]] for p in inputs(grid))


def grid_shape(grid):
    sides = grid["sideLens"]
    return prod(sides), 1 + grid["connPx"] ** len(sides)


def resolve(spec):
    widths = {f"{side}.{name}": channels if isinstance(channels, int) else len(channels)
              for side, fields in spec["layout"].items() for name, channels in fields.items()}
    if "grid" in spec:
        widths["cells"], widths["channels"] = grid_shape(spec["grid"])

    def port(p):
        dims = [widths[d] if isinstance(d, str) else d for d in p["dims"]]
        return {"optional": False, **p, "dims": dims}

    predictions = map(port, _SCHEMA["inference"] + _SCHEMA["boardHeads"])
    return {"inputs": list(map(port, inputs("grid" in spec))),
            "outputs": [p for p in predictions if 0 not in p["dims"]]}
