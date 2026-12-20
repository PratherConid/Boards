"""Target contracts across collection, replay and the training cache."""

import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from runtime import ROOT, configure

configure()

import numpy as np

from cli import parse_args
from examples import Game, pack_game
from native import Runtime, default_runner, invoke
from settings import expand


class Targets(unittest.TestCase):
    def test_search_settings_are_saved_and_checked(self):
        args = ["train.py", "--run", "unused", "--root-noise-weight", "0", "--full-visits", "21",
                "--forced-playouts", "1.5", "--value-targets", "blend", "--policy-target", "pruned"]
        with patch.object(sys, "argv", args):
            overrides = parse_args().overrides
        path = ROOT / "training/go-run.json"
        cfg = expand(path, overrides=overrides)
        self.assertEqual(cfg["search"]["visits"], 21)
        self.assertEqual(cfg["search"]["exploration"]["rootNoiseWeight"], 0)
        self.assertEqual(cfg["search"]["exploration"]["forcedPlayouts"], 1.5)
        self.assertEqual(cfg["training"]["policyTarget"], "pruned")
        self.assertFalse(cfg["network"]["temporal"])
        with self.assertRaisesRegex(ValueError, "rootNoiseConcentration"):
            expand(path, overrides={"search.exploration.rootNoiseConcentration": 0})

    def test_cheap_searches_advance_horizons_without_policy_rows(self):
        runtime = Runtime(default_runner(), 1, 1, 1, "cpu")
        with tempfile.TemporaryDirectory(dir=ROOT / "checkpoints") as temp:
            path = Path(temp) / "game.jsonl"
            runtime.play(path, "selfplay", "--sizes", 4, "--games", 1, "--visits", 8,
                         "--cheap-visits", 2, "--cheap-probability", 0.4, "--opening", 1)
            game = json.loads(path.read_bytes())
            decoded = invoke(runtime.runner, "replay", "--input", path, "--features")
        searched = {i: e["trace"]["decision"] for i, e in enumerate(game["events"])
                    if "trace" in e and e["trace"]["decision"]["mode"] == "search"}
        cheap = {i for i, d in searched.items() if not d["full"]}
        self.assertTrue(cheap)
        self.assertTrue(all(d["inherited"] == 0 for d in searched.values()))
        self.assertTrue(game["examples"])
        self.assertTrue(cheap.isdisjoint(r["node"] for r in game["examples"]))
        cache = Game(pack_game(game, decoded), "lcb")
        for i, row in enumerate(game["examples"]):
            # Independent forward expansion. Use this row's seat even as
            # later turns change actor. Terminal utility absorbs the tail.
            actor = row["actor"]
            self.assertEqual(decoded["valueTargets"][i], [game["values"][actor]])
            for j, (name, coeff) in enumerate((("valueLong", .176), ("valueMedium", .056), ("valueShort", .016))):
                factor = 1 / (1 + 16 * coeff)
                total, rest = 0, 1
                for node, decision in searched.items():
                    if node >= row["node"]:
                        total += rest * factor * decision["values"][actor]
                        rest *= 1 - factor
                expected = total + rest * game["values"][actor]
                self.assertAlmostEqual(decoded["temporalTargets"][name][i][0], expected, places=6)
                self.assertAlmostEqual(cache.rows["temporal"][i, j, 0], expected, places=6)
            for raw, (kept, adjusted) in zip(row["policy"], decoded["policyTargets"][i], strict=True):
                self.assertLessEqual(kept, raw[1])
                self.assertGreaterEqual(adjusted, kept)
                if kept == 0:
                    self.assertEqual(adjusted, 0)
        self.assertTrue(np.all(np.isfinite(cache.rows["lcb"])))
