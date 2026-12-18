"""Expand recipes and defaults once and compare the resulting immutable run settings."""

import json
import math
import platform
import subprocess
from pathlib import Path

from architectures import configure
from options import fields, positive
from artifacts import digest, encoded, file_digest
from runtime import ROOT


def load(path: Path):
    return json.loads(path.read_text(encoding="utf-8"))


def check(cfg: dict):
    train, search, gate = cfg["training"], cfg["search"], cfg["evaluation"]
    positive(steps=train["steps"], batch=train["batch"],
             replay=train["windowGames"], games=search["games"], initialGames=search["initialGames"],
             visits=search["visits"],
             cheapVisits=search["cheapVisits"], maxEvents=search["maxEvents"],
             cache=train["cacheMiB"])
    if train["splitBy"] not in ("game", "topology") or not 0 <= train["validation"] < 1:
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
    if search["teacherPolicy"] not in ("fixed", "latest", "promoted"):
        raise ValueError("Choose a fixed, latest or promoted teacherPolicy")
    if gate is None:
        return
    positive(pairs=gate["pairs"], matchVisits=gate["visits"])
    n = len(cfg["sources"])
    if gate["pairsBySource"] is None:
        rounds, remainder = divmod(gate["pairs"], n)
        gate["pairsBySource"] = [rounds + int(i < remainder) for i in range(n)]
    counts = gate["pairsBySource"]
    if (not isinstance(counts, list) or len(counts) != n or any(type(k) is not int or k < 1 for k in counts)
            or sum(counts) != gate["pairs"]):
        raise ValueError("Allocate at least one pair per source and a total of evaluation.pairs")
    if type(gate["reuseOpenings"]) is not bool:
        raise ValueError("Expected a boolean for reuseOpenings")
    if gate["ms"] is not None:
        positive(ms=gate["ms"])
    if not gate["opponents"] or not all(0 <= x <= 1 for x in [gate["incumbent"], *gate["opponents"].values()]):
        raise ValueError("Provide opponents and promotion thresholds between zero and one")
    if not 0 <= gate["confidencePenalty"] < math.inf:
        raise ValueError("Invalid promotion confidence penalty")
    if gate["confidencePenalty"] and gate["pairs"] < 2:
        raise ValueError("The confidence penalty requires at least two pairs")


def expand(path: Path, *, initial_games: int | None = None):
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
    search = fields(cfg["search"], ("games", "visits"), initialGames=None, opening=0, maxEvents=10000,
                    cheapProbability=0.0, cheapVisits=1, teacherPolicy="latest")
    if initial_games is not None:
        search["initialGames"] = initial_games
    elif "initialGames" not in cfg["search"]:
        search["initialGames"] = search["games"]
    cfg["search"] = search
    if cfg["evaluation"] is not None:
        cfg["evaluation"] = fields(cfg["evaluation"], ("pairs", "visits", "opponents", "incumbent"),
                                   opening=4, ms=None, confidencePenalty=0.0, pairsBySource=None, reuseOpenings=True)
    for section in (cfg["search"], cfg["evaluation"]):
        if section and (type(section["opening"]) is not int or section["opening"] < 0):
            raise ValueError("Opening must be a nonnegative integer")
    configure(cfg)
    check(cfg)
    return cfg


def versions(runner):
    import numpy as np
    import onnx
    import onnxruntime
    import onnxscript
    import torch
    git = subprocess.run(["git", "rev-parse", "HEAD"], cwd=ROOT, capture_output=True, text=True)
    files = [ROOT / "src/ai/tensors.json", ROOT / "Cargo.lock", ROOT / "Cargo.toml", *(ROOT / "src").rglob("*.rs"),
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
