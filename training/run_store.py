"""Run paths, verified artifact references and atomic iteration commits."""

import json
import os
from contextlib import contextmanager
from dataclasses import asdict, dataclass
from functools import cached_property
from pathlib import Path

from artifacts import checked, file_digest, load_torch, save_json
from runtime import inside
from settings import compare, load
from splits import SplitLedger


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

    def files(self, trained):
        required = (self.dataset, self.collection, self.metrics, self.state)
        return required + (self.weights, self.export, self.matches) if trained else required

    def verify(self, run_id, expected):
        manifest = json.loads(checked(self.manifest, expected))
        if manifest["iteration"] != self.number or manifest["run"] != run_id:
            raise ValueError(f"Iteration {self.number} does not belong to this run")
        for path in self.files(manifest["trained"]):
            if file_digest(path) != manifest["files"][path.name]:
                raise ValueError(f"Iteration {self.number} damaged at {path.name}")
        return manifest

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

    @cached_property
    def splits(self):
        return SplitLedger(self.data)

    @property
    def initial(self):
        return self.root / "initial.pt"

    @property
    def pointer(self):
        return self.root / "latest.json"

    @contextmanager
    def writer(self):
        """An OS lock is released on process exit. Never unlink the shared inode."""
        with inside(self.root / ".writer.lock").open("a+b") as stream:
            try:
                if os.name == "nt":
                    import msvcrt
                    stream.seek(0)
                    msvcrt.locking(stream.fileno(), msvcrt.LK_NBLCK, 1)
                else:
                    import fcntl
                    fcntl.flock(stream, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except OSError as error:
                raise ValueError(f"Cannot acquire the training writer lock for {self.root}") from error
            yield

    def inputs(self, settings):
        sources = settings["sources"]
        files = {self.recipes: {"sources": sources},
                 self.configs: {"sources": sources + [{"recipe": r} for r in settings["alternatives"]]}}
        if gate := settings["evaluation"]:
            files[self.evaluation] = {"sources": [dict(s, weight=n) for s, n in
                                                   zip(sources, gate["pairsBySource"], strict=True)]}
        return files

    def verify_inputs(self, settings):
        for path, expected in self.inputs(settings).items():
            compare(load(path), expected, path.name)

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

    def publish(self, run_id: str, run_digest: str, work: Iteration, previous: Progress, *, promoted: bool | None):
        # None means collection only. Keep both prior model pointers intact.
        trained = promoted is not None
        pointer = load(self.pointer)
        compare(pointer["runDigest"], run_digest, "runDigest")
        if pointer["iteration"] != previous.iteration or work.number != previous.iteration + 1:
            raise ValueError("The run advanced during this iteration")
        files = {p.name: file_digest(p) for p in work.files(trained)}
        candidate = previous.candidate
        if trained:
            candidate = Candidate(work.number, files[work.weights.name], files[work.export.name])
        checkpoint = Progress(work.number, candidate, candidate if promoted else previous.incumbent, files[work.state.name])
        save_json(work.manifest, {**asdict(checkpoint), "run": run_id, "files": files, "promoted": promoted,
                                  "trained": trained, "parent": pointer["manifest"]})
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
        manifest = work.verify(run_id, pointer["manifest"])
        candidate, incumbent = manifest["candidate"], manifest["incumbent"]
        return Progress(work.number, Candidate(**candidate) if candidate else None,
                        Candidate(**incumbent) if incumbent else None, manifest["state"])

    def restore(self, progress: Progress):
        work = self.iteration(progress.iteration)
        return load_torch(work.state, progress.state)

    def window(self, progress: Progress):
        return load(self.iteration(progress.iteration).dataset) if progress.iteration else {}
