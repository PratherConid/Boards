"""Run identity, immutable generation manifests and one atomic latest pointer."""

import json
import uuid
from pathlib import Path

from artifacts import checked, encoded, file_digest, load_torch, save_json, write, digest
from settings import compare, expand, load, specification, versions


def initialize(folder: Path, runtime, config: Path, warm: Path | None, retrain: list[Path]):
    cfg = expand(config)
    sources = [{"path": str(p.resolve()), "digest": file_digest(p)} for p in retrain]
    if any(p.stat().st_size == 0 for p in retrain):
        raise ValueError("Empty retraining source. Self-play was not started.")
    if folder.exists() and any(folder.iterdir()):
        raise ValueError("Choose an empty run directory or use --resume")
    folder.mkdir(exist_ok=True, parents=True)
    spec = specification(cfg, folder, runtime.runner)
    recipes = {"sources": cfg["sources"]}
    save_json(folder / "recipes.json", recipes)
    parent = None
    if warm:
        parent = file_digest(warm)
        initial = load_torch(warm, parent)
        for field in ("game", "rulesRevision", "encoder", "layout", "network"):
            compare(initial["spec"][field], spec[field], field)
        compare(initial["spec"].get("grid"), spec.get("grid"), "grid")
        write(folder / "warm.pt", checked(warm, parent))
    run = {
        "format": "boards-run-v1", "id": uuid.uuid4().hex, "settings": cfg,
        "spec": spec, "versions": versions(runtime.runner), "device": runtime.device,
        "warm": parent, "retrain": sources, "streams": "sha256-splitmix64-v1",
        "targets": "pruned-visits-v1",
    }
    save_json(folder / "run.json", run)
    save_json(folder / "latest.json", {
        "generation": 0, "runDigest": digest(encoded(run)), "manifest": None,
    })
    # Persistence canonicalizes dictionary order. Use the same representation
    # on fresh and resumed runs so equal weights also get the same file IDs.
    return load(folder / "run.json")


def resume(folder: Path, runtime, config: Path | None):
    run = load(folder / "run.json")
    if config:
        compare(run["settings"], expand(config))
    compare(run["device"], runtime.device, "device")
    compare(load(folder / "recipes.json"), {"sources": run["settings"]["sources"]}, "recipes")
    current = versions(runtime.runner)
    for key in sorted(current.keys() - {"commit"}):
        compare(run["versions"][key], current[key], f"versions.{key}")
    return run


def directory(number: int) -> str:
    return f"g-{number:06d}"


def latest(folder, run):
    pointer = load(folder / "latest.json")
    compare(pointer["runDigest"], digest(encoded(run)), "runDigest")
    number = pointer["generation"]
    if number == 0:
        return {"generation": 0, "incumbent": None}
    work = folder / directory(number)
    manifest = json.loads(checked(work / "manifest.json", pointer["manifest"]))
    if manifest["generation"] != number or manifest["run"] != run["id"]:
        raise ValueError("Generation does not belong to this run")
    for name, expected in manifest["files"].items():
        if file_digest(work / name) != expected:
            raise ValueError(f"Generation {number} damaged at {name}")
    return manifest


def commit(folder, work, run, previous, number, promoted):
    files = {
        name: file_digest(work / name) for name in (
            "dataset.json", "collection.json", "metrics.json", "state.pt",
            "candidate.pt", "candidate.onnx", "matches.json",
        )
    }
    candidate = {
        "directory": directory(number), "generation": number,
        "weights": files["candidate.pt"], "onnx": files["candidate.onnx"],
    }
    manifest = {
        "run": run["id"], "generation": number, "files": files,
        "incumbent": candidate if promoted else previous["incumbent"],
        "promoted": promoted, "candidate": candidate,
    }
    save_json(work / "manifest.json", manifest)
    save_json(folder / "latest.json", {
        "generation": number, "runDigest": digest(encoded(run)),
        "manifest": file_digest(work / "manifest.json"),
    })
    return manifest
