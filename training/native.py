"""Process boundary to the Rust training runner."""

import json
import os
import subprocess
import sys
import tempfile
from dataclasses import dataclass
from pathlib import Path

from runtime import ROOT, inside
from options import Search, Evaluation, exploration_flag, positive

SERVICE_MINIMA = {"wait_us": 0, "cache_mib": 0, "batch_mib": 1, "inference_timeout_ms": 1}


def encoder_args(spec):
    return ["--encoder", spec["encoder"], "--encoder-options", json.dumps(spec.get("encoderOptions", {}), allow_nan=False)]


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
    reply = subprocess.run([runner, command, *map(str, args)], capture_output=True)
    if reply.returncode:
        reason = reply.stderr.decode(errors="replace").strip()
        raise ValueError(f"boards-ai {command} failed (exit {reply.returncode}). {reason}")
    if reply.stderr:
        sys.stderr.write(reply.stderr.decode(errors="replace"))
    return json.loads(reply.stdout)


@dataclass(frozen=True)
class Runtime:
    runner: Path
    workers: int
    slots: int
    batch: int
    device: str
    wait_us: int | None = None
    cache_mib: int | None = None
    batch_mib: int | None = None
    inference_timeout_ms: int | None = None

    def __post_init__(self):
        positive(workers=self.workers, slots=self.slots, batch=self.batch)
        for name, minimum in SERVICE_MINIMA.items():
            value = getattr(self, name)
            if value is not None and (type(value) is not int or value < minimum):
                raise ValueError(f"{name} must be at least {minimum}")

    def service_args(self):
        args = ["--python", sys.executable]
        for name in SERVICE_MINIMA:
            value = getattr(self, name)
            if value is not None:
                args.extend(["--" + name.replace("_", "-"), value])
        return args

    def bind(self, recipes: Path, role: str, player: str):
        return invoke(self.runner, "bind", role, "--config", recipes,
                      "--model", player, *self.service_args())

    def describe(self, path, cfg):
        result = invoke(self.runner, "describe", "--config", path, *encoder_args(cfg), *grid_args(cfg))
        spec = result["spec"]
        spec["network"] = cfg["network"]
        n = len(cfg["sources"])
        catalog = {"sources": result["sources"][:n], "alternatives": result["sources"][n:]}
        return spec, catalog

    def preflight(self, schedule: Schedule, split: str, tasks: range, grid: dict):
        report = invoke(self.runner, "preflight", split, *schedule.args(), "--grid", json.dumps(grid, allow_nan=False),
                        "--start-index", tasks.start, "--games", len(tasks))
        capacity = min(len(tasks), self.slots * self.workers, self.batch)
        return dict(report, split=split, servingGeometryBytes=capacity * report["geometryBytesPerRow"])

    def inspect(self, path):
        return invoke(self.runner, "inspect", path)

    def selfplay(self, folder, offset, indices, schedule: Schedule, search: Search, spec, teacher: Teacher):
        exploration = []
        for key, value in search.exploration.items():
            exploration.extend(["--" + exploration_flag(key), value])
        for index, tasks in enumerate(task_ranges(indices), start=offset):
            path = folder / f"selfplay-{index:05}.partial"
            stats = self.play(
                path, "selfplay", *schedule.args(), *encoder_args(spec), "--model", teacher.argument,
                "--visits", search.visits, "--opening", search.opening, "--cheap-visits", search.cheapVisits,
                "--cheap-probability", search.cheapProbability, *exploration, *grid_args(spec), *tasks,
            )
            yield path, stats

    def match(self, path, schedule: Schedule, gate: Evaluation, candidate, opponent, budget, amount):
        return self.play(
            path, "match", *schedule.args(), "--model", candidate, "--against", opponent,
            "--games", 2 * gate.pairs, f"--{budget}", amount, "--opening", gate.opening,
        )

    def play(self, destination: Path, command: str, *args):
        return invoke(
            self.runner, command, "--output", inside(destination), *self.service_args(),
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
