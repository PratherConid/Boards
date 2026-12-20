"""Search settings and replay target semantics."""

import json

from test_support import RunnerCase, load, small_go


class Targets(RunnerCase):
    def test_search_settings_are_saved_and_checked(self):
        run = self.train("settings", small_go(), "--root-noise-weight", 0, "--full-visits", 21,
                         "--forced-playouts", 1.5, "--value-targets", "blend", "--policy-target", "pruned")
        cfg = load(run / "run.json")["settings"]
        search = cfg["search"]
        self.assertEqual(search["visits"], 21)
        self.assertEqual(search["exploration"]["rootNoiseWeight"], 0)
        self.assertEqual(search["exploration"]["forcedPlayouts"], 1.5)
        self.assertEqual(cfg["training"]["policyTarget"], "pruned")
        self.assertFalse(cfg["network"]["temporal"])
        plan = load(next((run / "data/games").glob("*.jsonl")))["plan"]
        self.assertEqual(plan["kind"], "selfPlay")
        self.assertEqual(plan["exploration"], search["exploration"])
        self.train("settings", None, "--initial-games", 5, error="settings.search.initialGames")
        self.train("invalid", small_go(), "--root-noise-concentration", 0, error="concentration")

    def test_cheap_searches_advance_horizons_without_policy_rows(self):
        path = self.base / "game.jsonl"
        self.invoke("selfplay", "--output", path, "--sizes", 4, "--games", 1, "--visits", 8,
                    "--cheap-visits", 2, "--cheap-probability", 0.4, "--opening", 1)
        game = load(path)
        decoded = json.loads(self.invoke("replay", "--input", path, "--features"))
        searched = {i: e["trace"]["decision"] for i, e in enumerate(game["events"])
                    if "trace" in e and e["trace"]["decision"]["mode"] == "search"}
        cheap = {i for i, d in searched.items() if not d["full"]}
        self.assertTrue(cheap)
        self.assertTrue(all(d["inherited"] == 0 for d in searched.values()))
        self.assertTrue(game["examples"])
        self.assertTrue(cheap.isdisjoint(r["node"] for r in game["examples"]))
        for i, row in enumerate(game["examples"]):
            # Independent forward expansion. Use this row's seat even as
            # later turns change actor. Terminal utility absorbs the tail.
            actor = row["actor"]
            self.assertEqual(decoded["valueTargets"][i], [game["values"][actor]])
            for name, coeff in (("valueLong", .176), ("valueMedium", .056), ("valueShort", .016)):
                factor = 1 / (1 + 16 * coeff)
                total, rest = 0, 1
                for node, decision in searched.items():
                    if node >= row["node"]:
                        total += rest * factor * decision["values"][actor]
                        rest *= 1 - factor
                expected = total + rest * game["values"][actor]
                self.assertAlmostEqual(decoded["temporalTargets"][name][i][0], expected, places=6)
            for raw, (kept, adjusted) in zip(row["policy"], decoded["policyTargets"][i], strict=True):
                self.assertLessEqual(kept, raw[1])
                self.assertGreaterEqual(adjusted, kept)
                if kept == 0:
                    self.assertEqual(adjusted, 0)
