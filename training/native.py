"""Process boundary to the Rust training runner."""

import json
import os
import subprocess
import sys
import tempfile
from dataclasses import dataclass
from pathlib import Path

from runtime import ROOT, inside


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

    def play(self, destination: Path, command: str, *args):
        return invoke(
            self.runner, command, "--output", inside(destination), "--python", sys.executable,
            "--workers", self.workers, "--games-per-worker", self.slots,
            "--batch-size", self.batch, "--device", self.device if command == "selfplay" else "cpu",
            *args,
        )


def verified(runner: Path, path: Path, learner: Path, audit: Path | None = None):
    """Stream observations alongside the durable records in the same order."""
    with path.open("rb") as source, path.open("rb") as rows, tempfile.TemporaryFile(dir=inside(ROOT / "checkpoints")) as errors:
        command = [runner, "replay", "--features", "--learner", learner]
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
