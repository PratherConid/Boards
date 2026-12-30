"""Fixtures for exercising the public boards-ai commands in an isolated directory."""

import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

from runtime import ROOT, configure, inside

configure()

TARGET = Path(os.environ.get("CARGO_TARGET_DIR", ROOT / "target"))
RUNNER = TARGET / "release" / ("boards-ai.exe" if os.name == "nt" else "boards-ai")


def load(path):
    return json.loads(path.read_bytes())


def lines(path):
    return [json.loads(line) for line in path.read_bytes().splitlines()]


def metrics(run, number):
    entry = lines(run / "metrics.jsonl")[number - 1]
    assert entry["iteration"] == number
    return entry


def trajectory(run, number):
    return run / "trajectories" / f"{number:06d}.jsonl"


def save(path, data):
    path.write_text(json.dumps(data), encoding="utf-8")


def heads(**enabled):
    return dict(temporal=False, futurePlies=[], futureActions=0, softPolicy=False, softFutureActions=0,
                scalarScore=False, scoreDistribution=False,
                utility=False, scoreStdev=False,
                temporalScore=False, shortScoreError=False, shortValueError=False, varianceTime=False) | enabled


def weighted_choice(*values, weights=None):
    return dict(kind="weightedChoice", values=list(values),
                weights=weights if weights is not None else [1] * len(values))


def small_go(*, cnn=False):
    cfg = load(ROOT / "training" / ("go-cnn-run.json" if cnn else "go-run.json"))
    generator = load(ROOT / "training/go.json")
    generator["board"]["source"] = "rectB(4, 4);"
    cfg["gameConfigMatcher"]["board"] = {"cleg": [generator["board"]["source"]]}
    generator["rules"]["moveBounds"] = {"maxPlies": 3}
    cfg.update(sources={"gameConfigGenerator": generator}, evaluation=None)
    # Keep the test workload independent of the full self-play schedule.
    cfg["network"] = dict(kind=cfg["network"]["kind"], width=8, layers=1)
    if not cnn:
        cfg["encoderOptions"]["nBound"] = 81
    # Window and recovery tests count exactly one copy per searched decision.
    cfg["search"] = dict(games=4, visits=4, cheapProbability=0,
                         sampling=dict(reduceVisits=False, policySurpriseDataWeight=0, valueSurpriseDataWeight=0))
    cfg["training"] = dict(steps=1, batch=2, minRows=6, samplesPerFresh=3,
                           ownership=0.2, valueTargets="separate",
                           gridAugmentation=dict(orientation=cnn, translation=cnn))
    return cfg


class RunnerCase(unittest.TestCase):
    def setUp(self):
        self.base = Path(self.enterContext(tempfile.TemporaryDirectory(dir=inside(ROOT / "checkpoints"))))

    def invoke(self, command, *args, error=None):
        options = []
        if command in ("train", "selfplay", "match"):
            options = ["--python", sys.executable, "--workers", "1"]
        result = subprocess.run([RUNNER, command, *options, *map(str, args)], cwd=ROOT,
                                capture_output=True, text=True, encoding="utf-8")
        if error:
            self.assertNotEqual(result.returncode, 0, result.stdout)
            self.assertIn(error, result.stderr)
        else:
            self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        return result.stdout

    def train(self, name, config=None, *options, error=None):
        run = self.base / name
        args = ["--resume"]
        if config is not None:
            path = self.base / f"{name}.json"
            save(path, config)
            args = ["--config", path]
        self.training_output = self.invoke("train", "--run", run, *args, *options, error=error)
        return run
