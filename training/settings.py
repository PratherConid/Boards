"""Expand recipes and defaults once and compare the resulting immutable run settings."""

import json
import math
import platform
import subprocess
from pathlib import Path

import numpy as np
import onnx
import onnxruntime
import onnxscript
import torch

from artifacts import digest, encoded, file_digest, save_json
from native import invoke
from runtime import ROOT


def load(path: Path):
    return json.loads(path.read_text(encoding="utf-8"))


def fields(data: dict, required=(), **defaults):
    if not isinstance(data, dict):
        raise ValueError("Expected an object in run settings")
    unknown = data.keys() - set(required) - defaults.keys()
    missing = set(required) - data.keys()
    if unknown or missing:
        raise ValueError(f"Unknown fields {sorted(unknown)}, missing fields {sorted(missing)}")
    return {**defaults, **data}


def positive(**fields_to_check):
    for key, value in fields_to_check.items():
        if type(value) is not int or value <= 0:
            raise ValueError(f"Expected a positive integer for {key}")


def check(cfg: dict):
    train, search, gate = cfg["training"], cfg["search"], cfg["evaluation"]
    positive(width=cfg["network"]["width"], steps=train["steps"], batch=train["batch"],
             replay=train["windowGames"], games=search["games"], visits=search["visits"],
             cheapVisits=search["cheapVisits"], maxEvents=search["maxEvents"],
             cache=train["cacheMiB"])
    if train["splitBy"] not in ("game", "topology") or not 0 < train["validation"] < 1:
        raise ValueError("Invalid validation split")
    if search["cheapVisits"] > search["visits"] or not 0 <= search["cheapProbability"] < 1:
        raise ValueError("Invalid cheap search budget")
    if not 0 <= train["averageDecay"] < 1 or not 0 < train["decay"] <= 1:
        raise ValueError("Invalid averaging or learning rate decay")
    for x in (train["samplesPerFresh"], train["learningRate"], *train["familyWeights"].values()):
        if not math.isfinite(x) or x <= 0:
            raise ValueError("Sampling weights, learning rate and sample cap must be positive")
    if not 0 <= train["ownership"] < math.inf:
        raise ValueError("Invalid auxiliary loss weight")
    if type(cfg["seed"]) is not int or not 0 <= cfg["seed"] < 2**64:
        raise ValueError("Expected an unsigned 64-bit run seed")
    if type(train["surprise"]) is not bool or type(train["rawVisits"]) is not bool:
        raise ValueError("Expected booleans for surprise and rawVisits")
    if type(train["augmentGrid"]) is not bool or (train["augmentGrid"] and "grid" not in cfg):
        raise ValueError("augmentGrid must be a boolean and can only be enabled for CNNs")
    if not isinstance(search["teacher"], str) or not search["teacher"]:
        raise ValueError("Choose a registered search teacher")
    if gate is None:
        return
    positive(pairs=gate["pairs"], matchVisits=gate["visits"])
    if gate["ms"] is not None:
        positive(ms=gate["ms"])
    if not gate["opponents"] or not all(0 <= x <= 1 for x in [gate["incumbent"], *gate["opponents"].values()]):
        raise ValueError("Provide opponents and promotion thresholds between zero and one")
    if not 0 <= gate["confidencePenalty"] < math.inf:
        raise ValueError("Invalid promotion confidence penalty")
    if gate["confidencePenalty"] and gate["pairs"] < 2:
        raise ValueError("The confidence penalty requires at least two pairs")


def expand(path: Path):
    cfg = fields(load(path), ("seed", "sources", "encoder", "network", "search", "training", "evaluation"),
                 alternatives=[], grid=None)
    if not cfg["sources"]:
        raise ValueError("A training run needs at least one source")

    def recipe(value):
        return load(path.parent / value) if isinstance(value, str) else value

    sources = [fields(row, ("recipe",), weight=1) for row in cfg["sources"]]
    for source in sources:
        positive(weight=source["weight"])
        source["recipe"] = recipe(source["recipe"])
    cfg["sources"] = sources
    cfg["alternatives"] = [recipe(value) for value in cfg["alternatives"]]
    cfg["training"] = fields(
        cfg["training"], ("steps", "batch", "windowGames", "samplesPerFresh"),
        learningRate=0.002, decay=1.0, averageDecay=0.98, ownership=0.0, surprise=False,
        validation=0.15, splitBy="game", familyWeights={}, cacheMiB=256, rawVisits=False, augmentGrid=False,
    )
    cfg["search"] = fields(cfg["search"], ("teacher", "games", "visits"), opening=0, maxEvents=10000,
                           cheapProbability=0.0, cheapVisits=1)
    if cfg["evaluation"] is not None:
        cfg["evaluation"] = fields(cfg["evaluation"], ("pairs", "visits", "opponents", "incumbent"),
                                   opening=4, ms=None, confidencePenalty=0.0)
    for section in (cfg["search"], cfg["evaluation"]):
        if section and (type(section["opening"]) is not int or section["opening"] < 0):
            raise ValueError("Opening must be a nonnegative integer")
    network = cfg["network"]
    grid = cfg.pop("grid")
    if network["kind"] == "residual-cnn-v1":
        cfg["grid"] = fields(grid, ("sideLens",), embedScale=1.0, connPx=0)
        sides = cfg["grid"]["sideLens"]
        if not isinstance(sides, list) or len(sides) not in (2, 3):
            raise ValueError("A CNN needs two or three grid side lengths")
        for side in sides:
            positive(side=side)
        scale, px = cfg["grid"]["embedScale"], cfg["grid"]["connPx"]
        if type(scale) not in (int, float) or not math.isfinite(scale) or scale <= 0:
            raise ValueError("Expected a finite positive embedScale")
        if type(px) is not int or px < 0:
            raise ValueError("Expected a nonnegative integer for connPx")
        net = fields(network, ("kind",), width=64, layers=max(sides), kernelSize=3)
        positive(layers=net["layers"], kernelSize=net["kernelSize"])
        if net["kernelSize"] < 3 or net["kernelSize"] % 2 == 0:
            raise ValueError("Expected an odd kernelSize of at least 3")
        cfg["network"] = dict(net, auxiliary=cfg["training"]["ownership"] > 0)
    elif grid is not None:
        raise ValueError("Only a CNN uses a grid")
    elif network["kind"] == "residual-graph-v1":
        cfg["network"] = fields(network, ("kind", "width", "layers"))
        positive(layers=network["layers"])
        cfg["network"]["auxiliary"] = cfg["training"]["ownership"] > 0
    elif network["kind"] != "pointwise-v1" or cfg["training"]["ownership"]:
        raise ValueError("Unknown network or unsupported ownership head")
    else:
        cfg["network"] = fields(network, ("kind", "width"))
    check(cfg)
    return cfg


def grid_args(cfg):
    return ["--grid", json.dumps(cfg["grid"], allow_nan=False)] if "grid" in cfg else []


def specification(cfg, folder, runner):
    all_sources = cfg["sources"] + [{"recipe": r} for r in cfg["alternatives"]]
    path = folder / "model-configs.json"
    save_json(path, {"sources": all_sources})
    spec = invoke(runner, "describe", "--config", path, "--encoder", cfg["encoder"], *grid_args(cfg))
    spec["network"] = cfg["network"]
    if cfg["evaluation"] and len(spec["layout"]["values"]) > 2:
        raise ValueError("Paired matches need two seats. Set evaluation to null for training only.")
    if cfg["network"].get("auxiliary") and not spec["layout"]["ownership"]:
        raise ValueError("This game does not provide ownership targets")
    return spec


def versions(runner):
    git = subprocess.run(["git", "rev-parse", "HEAD"], cwd=ROOT, capture_output=True, text=True)
    files = [ROOT / "Cargo.lock", ROOT / "Cargo.toml", *(ROOT / "src").rglob("*.rs"),
             *(ROOT / "public/chess_moves").glob("*.dl"), *(ROOT / "public/fonts/cleg").glob("*.ttf"),
             *(f for f in (ROOT / "training").glob("*.py") if not f.name.startswith("test_"))]
    sources = {str(f.relative_to(ROOT)): file_digest(f) for f in files}
    return {
        "commit": git.stdout.strip(), "sources": digest(encoded(sources)), "runner": file_digest(runner),
        "python": platform.python_version(), "numpy": np.__version__,
        "torch": str(torch.__version__), "onnx": onnx.__version__,
        "onnxruntime": onnxruntime.__version__, "onnxscript": onnxscript.__version__,
    }


def compare(saved, requested, path="settings"):
    if isinstance(saved, dict) and isinstance(requested, dict):
        for key in sorted(saved.keys() | requested.keys()):
            if key not in saved or key not in requested:
                raise ValueError(f"Resume field changed at {path}.{key}")
            compare(saved[key], requested[key], f"{path}.{key}")
    elif isinstance(saved, list) and isinstance(requested, list) and len(saved) == len(requested):
        for i, (a, b) in enumerate(zip(saved, requested)):
            compare(a, b, f"{path}[{i}]")
    elif saved != requested:
        raise ValueError(f"Resume mismatch at {path}: saved {saved!r}, requested {requested!r}")
