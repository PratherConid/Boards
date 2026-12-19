"""Expand recipes and defaults once and compare the resulting immutable run settings."""

import json
import math
import platform
import subprocess
from pathlib import Path

from architectures import configure
from options import EXPLORATION_PATH, POLICY_TARGETS, VALUE_TARGETS, exploration_settings, fields, positive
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
    if train["sampleBy"] not in ("game", "decision"):
        raise ValueError("Choose sampleBy game or decision")
    if not isinstance(train["familyWeights"], dict):
        raise ValueError("familyWeights must be a map of family IDs to weights")
    if search["cheapVisits"] > search["visits"] or not 0 <= search["cheapProbability"] < 1:
        raise ValueError("Invalid cheap search budget")
    if not 0 <= train["averageDecay"] < 1 or not 0 < train["decay"] <= 1:
        raise ValueError("Invalid averaging or learning rate decay")
    for x in (train["samplesPerFresh"], train["learningRate"], *train["familyWeights"].values()):
        if type(x) not in (int, float) or not math.isfinite(x) or x <= 0:
            raise ValueError("Sampling weights, learning rate and sample cap must be positive")
    if type(train["ownership"]) not in (int, float) or not 0 <= train["ownership"] < math.inf:
        raise ValueError("Invalid auxiliary loss weight")
    for name in ("seed", "modelSeed"):
        if type(cfg[name]) is not int or not 0 <= cfg[name] < 2**64:
            raise ValueError(f"Expected an unsigned 64-bit {name}")
    if type(train["surprise"]) is not bool:
        raise ValueError("Expected a boolean for surprise")
    if train["policyTarget"] not in POLICY_TARGETS or train["valueTargets"] not in VALUE_TARGETS:
        raise ValueError(f"Choose policyTarget from {POLICY_TARGETS} and valueTargets from {VALUE_TARGETS}")
    if type(train["augmentGrid"]) is not bool or (train["augmentGrid"] and cfg.get("grid") is None):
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


def apply_overrides(cfg, overrides):
    for key, value in (overrides or {}).items():
        section = cfg
        *parts, field = key.split(".")
        for part in parts:
            section = section.setdefault(part, {})
            if not isinstance(section, dict):
                raise ValueError(f"Expected an object in {key}")
        section[field] = value


def expand(path: Path, *, overrides=None):
    cfg = fields(load(path), ("seed", "sources", "encoder", "network", "search", "training", "evaluation"),
                 alternatives=[], grid=None, modelSeed=None, encoderOptions={})
    apply_overrides(cfg, overrides)
    if not isinstance(cfg["encoderOptions"], dict):
        raise ValueError("encoderOptions must be an object")
    if cfg["modelSeed"] is None:
        cfg["modelSeed"] = cfg["seed"]
    if not cfg["sources"]:
        raise ValueError("A training run needs at least one source")

    def recipe(value):
        return load(path.parent / value) if isinstance(value, str) else value

    sources = [fields(row, ("recipe",), weight=1, family=None, lineage=None) for row in cfg["sources"]]
    for source in sources:
        positive(weight=source["weight"])
        source["recipe"] = recipe(source["recipe"])
    cfg["sources"] = sources
    cfg["alternatives"] = [recipe(value) for value in cfg["alternatives"]]
    cfg["training"] = fields(
        cfg["training"], ("steps", "batch", "windowGames", "samplesPerFresh"),
        learningRate=0.002, decay=1.0, averageDecay=0.98, ownership=0.0, surprise=False,
        validation=0.15, splitBy="game", sampleBy="game", familyWeights={}, cacheMiB=256,
        policyTarget="lcb", valueTargets="terminal", augmentGrid=False,
    )
    search = fields(cfg["search"], ("games", "visits"), initialGames=None, opening=0, maxEvents=10000,
                    cheapProbability=0.0, cheapVisits=1, teacherPolicy="latest", exploration={})
    search["exploration"] = exploration_settings(search["exploration"])
    if "initialGames" not in cfg["search"]:
        search["initialGames"] = search["games"]
    cfg["search"] = search
    if cfg["evaluation"] is not None:
        cfg["evaluation"] = fields(cfg["evaluation"], ("pairs", "visits", "opponents", "incumbent"),
                                   opening=4, ms=None, confidencePenalty=0.0, pairsBySource=None, reuseOpenings=True)
    for section in (cfg["search"], cfg["evaluation"]):
        if section and (type(section["opening"]) is not int or section["opening"] < 0):
            raise ValueError("Opening must be a nonnegative integer")
    check(cfg)
    configure(cfg)
    return cfg


def versions(runner):
    import numpy as np
    import onnx
    import onnxruntime
    import onnxscript
    import torch
    git = subprocess.run(["git", "rev-parse", "HEAD"], cwd=ROOT, capture_output=True, text=True)
    files = [EXPLORATION_PATH, ROOT / "src/ai/tensors.json", ROOT / "Cargo.lock", ROOT / "Cargo.toml", *(ROOT / "src").rglob("*.rs"),
             *(ROOT / "public/chess_moves").glob("*.dl"), *(ROOT / "public/fonts/cleg").glob("*.ttf"),
             *(f for f in (ROOT / "training").glob("*.py") if not f.name.startswith("test_") and f.name != "archive.py")]
    sources = {f.relative_to(ROOT).as_posix(): file_digest(f) for f in files}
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
