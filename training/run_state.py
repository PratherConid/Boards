"""Preflight and publish a run. The immutable settings define resume identity."""

import tempfile
import uuid
from dataclasses import dataclass
from pathlib import Path

from architectures import create_model
from artifacts import checked, encoded, file_digest, load_torch, save_json, write, digest
from collection import CollectionPlan
from native import Runtime, Teacher, Schedule
from options import Search, Training, Evaluation
from run_store import Store, Progress
from runtime import inside
from settings import compare, expand, load, versions


@dataclass(frozen=True)
class Run:
    store: Store
    id: str
    digest: str
    seed: int
    spec: dict
    search: Search
    training: Training
    evaluation: Evaluation | None
    initial: Teacher | None
    retrain: list
    warm: str | None

    @classmethod
    def read(cls, store: Store, manifest: dict):
        cfg = manifest["settings"]
        initial = manifest["initialTeacher"]
        search = Search(**cfg["search"])
        gate = cfg["evaluation"]
        return cls(store, manifest["id"], digest(encoded(manifest)), cfg["seed"], manifest["spec"],
                   search, Training(**cfg["training"]), Evaluation(**gate) if gate else None,
                   Teacher(search.teacher, initial) if initial else None, manifest["retrain"], manifest["warm"])

    def teacher(self, progress: Progress) -> Teacher | None:
        if self.retrain or self.search.teacherPolicy == "fixed":
            return self.initial
        ref = progress.candidate if self.search.teacherPolicy == "latest" else progress.incumbent
        if ref is None:
            return self.initial
        # The runner resolves the encoder to a registration for each game.
        return Teacher(self.store.candidate(ref), {"id": None, "encoder": self.spec["encoder"], "model": ref.weights})

    def collection(self, progress: Progress):
        schedule = Schedule(self.id, self.store.recipes, self.seed, self.search.maxEvents)
        return CollectionPlan(schedule, self.search, self.spec, self.training.splitBy,
                              self.teacher(progress), self.retrain)

    def latest(self):
        return self.store.latest(self.id, self.digest)


def evaluation_pool(cfg):
    if gate := cfg["evaluation"]:
        return {"sources": [dict(s, weight=count) for s, count in
                            zip(cfg["sources"], gate["pairsBySource"], strict=True)]}


def prepare(store: Store, runtime: Runtime, cfg, warm: Path | None, sources):
    save_json(store.recipes, {"sources": cfg["sources"]})
    save_json(store.configs, {"sources": cfg["sources"] + [{"recipe": r} for r in cfg["alternatives"]]})
    spec = runtime.describe(store.configs, cfg)
    if cfg["network"].get("auxiliary") and not spec["layout"]["ownership"]:
        raise ValueError("This game does not provide ownership targets")
    teacher = None if sources else runtime.bind(store.recipes, "teacher", cfg["search"]["teacher"])
    if pool := evaluation_pool(cfg):
        save_json(store.evaluation, pool)
        for name in cfg["evaluation"]["opponents"]:
            runtime.bind(store.evaluation, "opponent", name)

    model = create_model(spec)
    parent = None
    if warm:
        parent = file_digest(warm)
        initial = load_torch(warm, parent)
        for field in ("game", "rulesRevision", "encoder", "layout", "network", "grid"):
            compare(initial["spec"].get(field), spec.get(field), field)
        model.load_state_dict(initial["weights"])
        write(store.warm, checked(warm, parent))
    model.to(runtime.device)
    manifest = {
        "format": "boards-run-v2", "id": uuid.uuid4().hex, "settings": cfg,
        "spec": spec, "versions": versions(runtime.runner), "device": runtime.device,
        "initialTeacher": teacher, "warm": parent, "retrain": sources,
        "streams": "sha256-splitmix64-v1", "targets": "pruned-visits-v1",
    }
    save_json(store.manifest, manifest)
    save_json(store.pointer, {"iteration": 0, "runDigest": digest(encoded(manifest)), "manifest": None})


def initialize(folder: Path, runtime: Runtime, config: Path, warm: Path | None, retrain: list[Path]):
    folder = inside(folder)
    cfg = expand(config)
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
            folder.rmdir()  # Fails if anything appeared during preflight.
        stage.root.rename(folder)
    store = Store(folder)
    return Run.read(store, load(store.manifest))


def resume(folder: Path, runtime: Runtime, config: Path | None):
    store = Store(inside(folder))
    manifest = load(store.manifest)
    cfg = manifest["settings"]
    if config:
        compare(cfg, expand(config))
    compare(manifest["device"], runtime.device, "device")
    compare(load(store.recipes), {"sources": cfg["sources"]}, "recipes")
    if pool := evaluation_pool(cfg):
        compare(load(store.evaluation), pool, "evaluation")
    current = versions(runtime.runner)
    for key in sorted(current.keys() - {"commit"}):
        compare(manifest["versions"][key], current[key], f"versions.{key}")
    return Run.read(store, manifest)
