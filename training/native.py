"""Process boundary to the Rust training runner."""

import json
import os
import subprocess
import sys
import tempfile
from dataclasses import dataclass
from pathlib import Path

from runtime import ROOT, inside
from options import Search, Evaluation


def grid_args(spec):
    return ["--grid", json.dumps(spec["grid"], allow_nan=False)] if "grid" in spec else []


@dataclass(frozen=True)
class UniformTeacher:
    argument = "uniform"

    @property
    def binding(self):
        return {"id": self.argument, "encoder": None, "model": None}


@dataclass(frozen=True)
class NetworkTeacher:
    argument: Path
    encoder: str
    digest: str

    @property
    def binding(self):
        return {"id": None, "encoder": self.encoder, "model": self.digest}


Teacher = UniformTeacher | NetworkTeacher


@dataclass(frozen=True)
class Schedule:
    run: str
    recipes: Path
    seed: int
    max_events: int

    def args(self):
        return ["--config", self.recipes, "--run", self.run, "--seed", self.seed, "--max-events", self.max_events]


def task_ranges(indices):
    if indices and indices[-1] - indices[0] + 1 == len(indices):
        yield ["--start-index", indices[0], "--games", len(indices)]
    else:
        for start in range(0, len(indices), 512):
            yield ["--indices", ",".join(map(str, indices[start:start + 512]))]


def default_runner() -> Path:
    target = Path(os.getenv("CARGO_TARGET_DIR", ROOT / "target"))
    return target / "release" / ("boards-ai.exe" if os.name == "nt" else "boards-ai")


def invoke(runner, command, *args):
    reply = subprocess.run([runner, command, *map(str, args)], stdout=subprocess.PIPE, check=True)
    return json.loads(reply.stdout)


@dataclass(frozen=True)
class Runtime:
    runner: Path
    workers: int
    slots: int
    batch: int
    device: str

    def bind(self, recipes: Path, role: str, player: str):
        return invoke(self.runner, "bind", role, "--config", recipes,
                      "--model", player, "--python", sys.executable)

    def describe(self, path, cfg):
        spec = invoke(self.runner, "describe", "--config", path, "--encoder", cfg["encoder"], *grid_args(cfg))
        spec["network"] = cfg["network"]
        return spec

    def inspect(self, path):
        return invoke(self.runner, "inspect", path)["spec"]

    def selfplay(self, folder, offset, indices, schedule: Schedule, search: Search, spec, teacher: Teacher):
        for index, tasks in enumerate(task_ranges(indices), start=offset):
            path = folder / f"selfplay-{index:05}.partial"
            stats = self.play(
                path, "selfplay", *schedule.args(), "--encoder", spec["encoder"], "--model", teacher.argument,
                "--visits", search.visits, "--opening", search.opening, "--cheap-visits", search.cheapVisits,
                "--cheap-probability", search.cheapProbability, *grid_args(spec), *tasks,
            )
            yield path, stats

    def match(self, path, schedule: Schedule, gate: Evaluation, candidate, opponent, budget, amount):
        return self.play(
            path, "match", *schedule.args(), "--model", candidate, "--against", opponent,
            "--games", 2 * gate.pairs, f"--{budget}", amount, "--opening", gate.opening,
        )

    def play(self, destination: Path, command: str, *args):
        return invoke(
            self.runner, command, "--output", inside(destination), "--python", sys.executable,
            "--workers", self.workers, "--games-per-worker", self.slots,
            "--batch-size", self.batch, "--device", self.device if command == "selfplay" else "cpu",
            *args,
        )


def verified(runner: Path, path: Path, learner: Path, audit: Path | None = None, teacher=None):
    """Stream observations alongside the durable records in the same order."""
    with path.open("rb") as source, path.open("rb") as rows, tempfile.TemporaryFile(dir=inside(ROOT / "checkpoints")) as errors:
        command = [runner, "replay", "--features", "--learner", learner]
        if teacher is not None:
            command.extend(["--teacher", json.dumps(teacher)])
        if audit:
            command.extend(["--audit", audit])
        with subprocess.Popen(command, stdin=source, stdout=subprocess.PIPE, stderr=errors) as process:
            try:
                for record in rows:
                    encoded = process.stdout.readline()
                    if not encoded:
                        break
                    game, decoded = json.loads(record), json.loads(encoded)
                    if decoded["index"] != game["index"]:
                        raise ValueError("Replay did not preserve the game index")
                    yield record, game, decoded
                else:
                    if process.stdout.readline():
                        raise ValueError("Replay produced extra games")
                    if not process.wait():
                        return
                errors.seek(0)
                reason = errors.read().decode(errors="replace").strip()
                raise ValueError(f"Replay failed for {path}. {reason}")
            finally:
                if process.poll() is None:
                    process.kill()
