"""Run paths, verified artifact references and atomic iteration commits."""

import json
import os
from dataclasses import asdict, dataclass
from pathlib import Path

from artifacts import checked, file_digest, load_torch, save_json
from runtime import inside
from settings import compare, load


@dataclass(frozen=True)
class Candidate:
    iteration: int
    weights: str
    onnx: str


@dataclass(frozen=True)
class Progress:
    iteration: int = 0
    candidate: Candidate | None = None
    incumbent: Candidate | None = None
    state: str | None = None


@dataclass(frozen=True)
class Iteration:
    folder: Path
    number: int

    @property
    def weights(self):
        return self.folder / "candidate.pt"

    @property
    def export(self):
        return self.folder / "candidate.onnx"

    @property
    def state(self):
        return self.folder / "state.pt"

    @property
    def dataset(self):
        return self.folder / "dataset.json"

    @property
    def matches(self):
        return self.folder / "matches.json"

    @property
    def collection(self):
        return self.folder / "collection.json"

    @property
    def metrics(self):
        return self.folder / "metrics.json"

    @property
    def manifest(self):
        return self.folder / "manifest.json"

    def files(self):
        return (self.dataset, self.collection, self.metrics, self.state, self.weights, self.export, self.matches)

    def retire_attempts(self):
        for pattern in ("selfplay-*.partial", "selfplay-*.recovered", "selfplay-*.stats", "retrain.jsonl"):
            for path in self.folder.glob(pattern):
                inside(path).unlink()


@dataclass(frozen=True)
class Store:
    root: Path

    @property
    def manifest(self):
        return self.root / "run.json"

    @property
    def recipes(self):
        return self.root / "recipes.json"

    @property
    def evaluation(self):
        return self.root / "evaluation.json"

    @property
    def configs(self):
        return self.root / "model-configs.json"

    @property
    def data(self):
        return self.root / "data"

    @property
    def initial(self):
        return self.root / "initial.pt"

    @property
    def pointer(self):
        return self.root / "latest.json"

    def iteration(self, number: int):
        return Iteration(inside(self.root / f"i-{number:06d}"), number)

    def data_reference(self, work: Iteration):
        return Path(os.path.relpath(self.data, work.folder)).as_posix()

    def candidate(self, ref: Candidate, *, export=False):
        work = self.iteration(ref.iteration)
        path, expected = (work.export, ref.onnx) if export else (work.weights, ref.weights)
        if file_digest(path) != expected:
            raise ValueError(f"Candidate changed at {path}")
        return path

    def publish(self, run_id: str, run_digest: str, work: Iteration, incumbent: Candidate | None, promoted: bool):
        files = {p.name: file_digest(p) for p in work.files()}
        candidate = Candidate(work.number, files[work.weights.name], files[work.export.name])
        checkpoint = Progress(work.number, candidate, candidate if promoted else incumbent, files[work.state.name])
        save_json(work.manifest, {**asdict(checkpoint), "run": run_id, "files": files, "promoted": promoted})
        save_json(self.pointer, {
            "iteration": work.number, "runDigest": run_digest, "manifest": file_digest(work.manifest),
        })
        work.retire_attempts()
        return checkpoint

    def latest(self, run_id: str, run_digest: str):
        pointer = load(self.pointer)
        compare(pointer["runDigest"], run_digest, "runDigest")
        if not pointer["iteration"]:
            return Progress()
        work = self.iteration(pointer["iteration"])
        manifest = json.loads(checked(work.manifest, pointer["manifest"]))
        if manifest["iteration"] != work.number or manifest["run"] != run_id:
            raise ValueError("Iteration does not belong to this run")
        for path in work.files():
            if file_digest(path) != manifest["files"][path.name]:
                raise ValueError(f"Iteration {work.number} damaged at {path.name}")
        incumbent = manifest["incumbent"]
        return Progress(work.number, Candidate(**manifest["candidate"]), Candidate(**incumbent) if incumbent else None,
                        manifest["state"])

    def restore(self, progress: Progress):
        work = self.iteration(progress.iteration)
        return load_torch(work.state, progress.state)

    def window(self, progress: Progress):
        return load(self.iteration(progress.iteration).dataset) if progress.iteration else {}
