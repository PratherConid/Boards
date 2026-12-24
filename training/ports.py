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


def resolve(spec, *, training=False):
    widths = {f"{side}.{name}": len(channels)
              for side, fields in spec["layout"].items() for name, channels in fields.items()}
    widths["horizons"] = len(HORIZONS)
    if "grid" in spec:
        widths["cells"], widths["channels"] = grid_shape(spec["grid"])

    def port(p):
        dims = [widths[d] if isinstance(d, str) else d for d in p["dims"]
                if d != "outputs.valueClasses" or widths.get(d)]
        return {"optional": False, **p, "dims": dims}

    ports = {"inputs": list(map(port, inputs("grid" in spec))),
             "outputs": list(map(port, _SCHEMA["outputs"]))}
    utility = _SCHEMA["utilities"] if widths.get("outputs.utilities") else None
    if utility:
        ports["outputs"].append(port(utility))
    if training:
        labels = list(_SCHEMA["supervision"])
        if utility:
            labels.append(utility)
        if "grid" in spec:
            labels.extend(_SCHEMA["membership"])
        ports["supervision"] = list(map(port, labels))
    return ports
