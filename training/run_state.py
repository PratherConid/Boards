"""Initialize and publish a run. The immutable settings define resume identity."""

import tempfile
import uuid
from copy import deepcopy
from dataclasses import dataclass
from pathlib import Path

from architectures import create_model
from artifacts import digest, encoded, file_digest, load_torch, save_json, save_torch
from collection import CollectionPlan
from data_window import check_families, snapshot
from native import NetworkTeacher, Runtime, Schedule, Teacher, UniformTeacher
from options import ADAMW, CLIP_NORM, Search, Training, Evaluation
from run_store import Candidate, Store, Progress
from runtime import inside
from settings import apply_overrides, compare, expand, load, versions

RUN_FORMAT = "boards-run-v6"


@dataclass(frozen=True)
class Run:
    store: Store
    id: str
    digest: str
    seed: int
    spec: dict
    catalog: dict
    initial_split: dict
    search: Search
    training: Training
    evaluation: Evaluation | None
    initial_weights: str
    warm_start: bool
    retrain: list

    @classmethod
    def read(cls, store: Store, manifest: dict):
        cfg = manifest["settings"]
        search = Search(**cfg["search"])
        gate = Evaluation(**cfg["evaluation"], bindings=manifest["opponentBindings"]) if cfg["evaluation"] else None
        return cls(store, manifest["id"], digest(encoded(manifest)), cfg["seed"], manifest["spec"],
                   manifest["catalog"], manifest["initialSplit"], search, Training(**cfg["training"]), gate,
                   manifest["initialWeights"], manifest["warm"] is not None, manifest["retrain"])

    def teacher(self, ref: Candidate | None) -> Teacher | None:
        if self.retrain:
            return None
        if ref is not None:
            return NetworkTeacher(self.store.candidate(ref), self.spec["encoder"], ref.weights)
        if not self.warm_start:
            return UniformTeacher()
        if file_digest(self.store.initial) != self.initial_weights:
            raise ValueError("Warm-start network changed since the run was created")
        return NetworkTeacher(self.store.initial, self.spec["encoder"], self.initial_weights)

    def collection(self, progress: Progress):
        schedule = Schedule(self.id, self.store.recipes, self.seed, self.search.maxEvents)
        ref = {"latest": progress.candidate, "promoted": progress.incumbent,
               "fixed": None}[self.search.teacherPolicy]
        return CollectionPlan(schedule, self.search, self.spec, self.training.splitBy,
                              self.teacher(ref), ref.iteration if ref else 0, self.retrain)

    def freeze(self, work, fresh, progress: Progress):
        return snapshot(self.store, work, fresh, self.store.window(progress), self.training, self.seed,
                        catalog=self.catalog, initial_split=self.initial_split, offline=bool(self.retrain))

    def latest(self):
        return self.store.latest(self.id, self.digest)


def opponent_models(cfg):
    """Pin file identity on disk. Each player binds to its actual game in Rust."""
    models = {}
    for name in cfg["evaluation"]["opponents"]:
        alias, sep, path = name.partition("=")
        if not sep:
            path = alias
        models[name] = file_digest(Path(path)) if sep or path.endswith((".pt", ".onnx")) else None
    return models


def initialize_network(store: Store, spec: dict, seed: int, device: str, warm: Path | None, strategy: str):
    """Pin the learner's starting weights before any self-play can start."""
    import torch

    torch.manual_seed(seed)
    model = create_model(spec)
    parent, initial = None, {}
    if warm:
        parent = file_digest(warm)
        initial = load_torch(warm, parent)
        for field in ("game", "rulesRevision", "encoder", "encoderOptions", "layout", "network", "grid"):
            compare(initial["spec"].get(field), spec.get(field), field)
        model.load_state_dict(initial["weights"])
    # A warm start can have different recipes. Bind the weights to this run's spec.
    history = store.splits.inherit(strategy, warm, initial)
    save_torch(store.initial, {"spec": spec, "weights": model.state_dict(), "splitHistory": history, "data": "data"})
    model.to(device)
    return parent, history


def prepare(store: Store, runtime: Runtime, cfg, warm: Path | None, sources):
    for path, data in store.inputs(cfg).items():
        save_json(path, data)
    spec, catalog = runtime.describe(store.configs, cfg)
    # Offline runs can also weight families present only in the incoming records.
    check_families(catalog["sources"], {} if sources else cfg["training"]["familyWeights"])
    if cfg["network"].get("auxiliary") and not spec["layout"]["ownership"]:
        raise ValueError("This game does not provide ownership targets")
    opponents = opponent_models(cfg) if cfg["evaluation"] else {}

    parent, history = initialize_network(store, spec, cfg["modelSeed"], runtime.device, warm,
                                         cfg["training"]["splitBy"])
    manifest = {
        "format": RUN_FORMAT, "id": uuid.uuid4().hex, "settings": cfg,
        "spec": spec, "catalog": catalog, "versions": versions(runtime.runner), "device": runtime.device,
        "opponentBindings": opponents, "initialSplit": history,
        "optimizer": {"kind": "AdamW", "group": "all parameters", "clipNorm": CLIP_NORM, **ADAMW},
        "initialWeights": file_digest(store.initial), "warm": parent, "retrain": sources,
        "streams": "sha256-splitmix64-v1", "targets": "search-targets-v2",
    }
    save_json(store.manifest, manifest)
    save_json(store.pointer, {"iteration": 0, "runDigest": digest(encoded(manifest)), "manifest": None})


def initialize(folder: Path, runtime: Runtime, config: Path, warm: Path | None, retrain: list[Path],
               *, overrides=None):
    folder = inside(folder)
    cfg = expand(config, overrides=overrides)
    if retrain and any(key.startswith("search.") for key in overrides or {}):
        raise ValueError("--retrain imports a dataset and cannot change its self-play settings")
    if not retrain and cfg["search"]["teacherPolicy"] == "promoted" and cfg["evaluation"] is None:
        raise ValueError("The promoted teacher policy requires evaluation")
    sources = [{"path": str(p.resolve()), "digest": file_digest(p)} for p in retrain]
    if any(p.stat().st_size == 0 for p in retrain):
        raise ValueError("Empty retraining source. Self-play was not started.")
    if folder.exists() and any(folder.iterdir()):
        raise ValueError("Choose an empty run directory or use --resume")
    inside(folder.parent).mkdir(exist_ok=True, parents=True)
    with tempfile.TemporaryDirectory(dir=folder.parent) as tmp:
        stage = Store(Path(tmp))
        prepare(stage, runtime, cfg, warm, sources)
        # Windows requires the destination of a directory rename to be absent.
        if folder.exists():
            folder.rmdir()  # Fails if anything appeared during initialization.
        stage.root.rename(folder)
    store = Store(folder)
    return Run.read(store, load(store.manifest))


def resume(folder: Path, runtime: Runtime, config: Path | None, *, overrides=None):
    store = Store(inside(folder))
    manifest = load(store.manifest)
    compare(manifest["format"], RUN_FORMAT, "format")
    cfg = manifest["settings"]
    if config:
        compare(cfg, expand(config, overrides=overrides))
    elif overrides:
        requested = deepcopy(cfg)
        apply_overrides(requested, overrides)
        compare(cfg, requested)
    compare(manifest["device"], runtime.device, "device")
    store.verify_inputs(cfg)
    if cfg["evaluation"]:
        compare(manifest["opponentBindings"], opponent_models(cfg), "opponentBindings")
    current = versions(runtime.runner)
    for key in sorted(current.keys() - {"commit"}):
        compare(manifest["versions"][key], current[key], f"versions.{key}")
    return Run.read(store, manifest)
