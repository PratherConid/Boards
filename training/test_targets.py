"""Search settings and replay target semantics."""

import json

from test_support import RunnerCase, load, save, small_go


class Targets(RunnerCase):
    def test_search_settings_are_saved_and_checked(self):
        run = self.train("settings", small_go(), "--root-noise-weight", 0, "--full-visits", 21,
                         "--forced-playouts", 1.5, "--value-targets", "blend", "--policy-target", "pruned",
                         "--punish-early-resign")
        cfg = load(run / "run.json")["settings"]
        search = cfg["search"]
        self.assertEqual(search["visits"], 21)
        self.assertEqual(search["exploration"]["rootNoiseWeight"], 0)
        self.assertEqual(search["exploration"]["forcedPlayouts"], 1.5)
        self.assertEqual(cfg["training"]["policyTarget"], "pruned")
        self.assertFalse(cfg["network"]["temporal"])
        record = load(next((run / "data/games").glob("*.jsonl")))
        self.assertEqual(record["utility"], {"punishEarlyResign": True})
        self.assertEqual(cfg["utility"], record["utility"])
        plan = record["plan"]
        self.assertEqual(plan["kind"], "selfPlay")
        self.assertEqual(plan["exploration"], search["exploration"])
        self.train("settings", None, "--initial-games", 5, error="--initial-games")
        self.train("invalid", small_go(), "--root-noise-concentration", 0, error="concentration")

    def test_go_pair_order_and_resignation_history(self):
        # No stone scores, so even random play must leave the active seats tied.
        recipe = small_go()["sources"][0]["recipe"]
        recipe["rules"].update(seatCount=4, stoneOwners=[[], []], komi=[0, 0, 2, 1])
        source = self.base / "go.json"
        save(source, recipe)
        args = ("--config", source, "--games", 1, "--visits", 4, "--cheap-probability", 0)
        first = self.base / "first.jsonl"
        self.invoke("selfplay", *args, "--output", first)
        game = load(first)
        save(source, dict(version=1, actionVersion=1, rulesVersion=game["rulesVersion"], config=game["config"],
                          head=2, tree=dict(nodes=[dict(parent=i, event=dict(kind="resign", actor=i+2))
                                                   for i in range(2)])))
        for ordered in (False, True):
            path = self.base / f"{ordered}.jsonl"
            self.invoke("selfplay", *args, "--output", path, *(["--punish-early-resign"] if ordered else []))
            game = load(path)
            self.assertEqual(game["result"]["winners"], [0, 1])
            decoded = json.loads(self.invoke("replay", "--input", path, "--features"))
            ahead, tied, behind = [1, 0, 0], [0, 1, 0], [0, 0, 1]
            last = behind if ordered else tied
            self.assertEqual(decoded["valueTargets"][0], tied + ahead * 4 + last)
            for horizon in decoded["temporalTargets"].values():
                self.assertEqual(horizon[0][-3:], last)
            game["events"][2]["trace"]["decision"]["outcomes"][-3:] = ahead
            save(path, game)
            self.invoke("replay", "--input", path, error="contradict")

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
                        total += rest * factor * decision["outcomes"][actor]
                        rest *= 1 - factor
                expected = total + rest * game["values"][actor]
                self.assertAlmostEqual(decoded["temporalTargets"][name][i][0], expected, places=6)
            for raw, (kept, adjusted) in zip(row["policy"], decoded["policyTargets"][i], strict=True):
                self.assertLessEqual(kept, raw[1])
                self.assertGreaterEqual(adjusted, kept)
                if kept == 0:
                    self.assertEqual(adjusted, 0)
