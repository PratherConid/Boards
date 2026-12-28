"""Search settings and replay target semantics."""

import json

from test_support import RunnerCase, lines, load, metrics, save, small_go, trajectory


class Targets(RunnerCase):
    def test_search_settings_are_saved_and_checked(self):
        config = small_go()
        config["search"]["sampling"] = dict(reducedVisitsMin=3, reduceVisitsThresholdLookback=1)
        run = self.train("settings", config, "--root-noise-weight", 0, "--full-visits", 21,
                         "--min-rows", 1, "--policy-surprise-data-weight", 0.6, "--use-search-value-surprise",
                         "--forced-playouts", 1.5, "--value-targets", "blend", "--policy-log-factor", 4.5,
                         "--punish-early-resign", "--static-utility-multiplier", 0.25)
        cfg = load(run / "run.json")["settings"]
        search = cfg["search"]
        self.assertEqual(search["visits"], 21)
        self.assertEqual(search["exploration"]["rootNoiseWeight"], 0)
        self.assertEqual(search["exploration"]["forcedPlayouts"], 1.5)
        self.assertEqual(cfg["training"]["policyLogFactor"], 4.5)
        self.assertFalse(cfg["network"]["temporal"])
        games = lines(trajectory(run, 1))
        record = games[0]
        data = metrics(run, 1)["dataset"]
        samples = [sum(d["copies"] * len(d.get("policies", [])) for e in game["events"]
                       if (d := e.get("trace", {}).get("decision", {})).get("mode") == "search") for game in games]
        self.assertEqual(data["rows"], samples)
        self.assertEqual(sum(samples), data["summary"]["rows"])
        self.assertEqual(record["utility"], {"punishEarlyResign": True, "staticUtilityMultiplier": 0.25})
        self.assertEqual(cfg["utility"], record["utility"])
        self.assertEqual(load(run / "run.json")["spec"]["utility"], record["utility"])
        # A standalone neural teacher carries its objective, even without the run settings.
        game = self.base / "neural.jsonl"
        source = self.base / "source.json"
        save(source, cfg["sources"][0]["gameConfigGenerator"])
        args = ("--config", source, "--model", run / "models/000001.onnx", "--games", 1, "--visits", 2)
        self.invoke("selfplay", *args, "--output", game)
        self.assertEqual(load(game)["utility"], record["utility"])
        self.invoke("selfplay", *args, "--output", self.base / "conflict.jsonl",
                    "--static-utility-multiplier", 1, error="conflict")
        plan = record["plan"]
        self.assertEqual(plan["kind"], "selfPlay")
        self.assertEqual(plan["exploration"], search["exploration"])
        self.assertEqual(plan["sampling"], search["sampling"])
        self.assertEqual(plan["sampling"]["reducedVisitsMin"], 3)
        self.assertEqual(plan["sampling"]["policySurpriseDataWeight"], 0.6)
        self.assertEqual(plan["sampling"]["valueSurpriseDataWeight"], 0.1)
        self.assertTrue(plan["sampling"]["useSearchValueSurprise"])
        self.train("settings", None, "--min-rows", 0, error="--min-rows")
        self.train("invalid", small_go(), "--root-noise-concentration", 0, error="concentration")
        self.train("invalid", small_go(), "--policy-log-factor", 1, error="policyLogFactor")

    def test_go_pair_order_and_resignation_history(self):
        # No stone scores, so even random play must leave the active seats tied.
        generator = small_go()["sources"][0]["gameConfigGenerator"]
        neutral = dict(territory=[0] * 4, stones=[0] * 4, captures=[[0] * 4] * 4)
        generator["rules"].update(seatCount=4, scoring=[neutral, neutral], komi=[0, 0, 2, 1])
        source = self.base / "go.json"
        save(source, generator)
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
            self.assertEqual(decoded["contract"]["layout"]["outputs"]["utilities"],
                             ["seat.0", "seat.1", "seat.2", "seat.3"])
            # The board was scored after two resignations. Points include komi
            # for all four seats. Normalization uses the two stone colors.
            self.assertEqual(decoded["scores"], [0, 0, 2, 1])
            self.assertEqual(decoded["scoreScale"], 2 / 16)
            # A resigned seat has zero static payoff, regardless of its komi.
            self.assertEqual(decoded["utilities"], [0.5, 0.5, -0.75, -0.25] if ordered else [0.5, 0.5, -0.5, -0.5])
            ahead, tied, behind = [1, 0, 0], [0, 1, 0], [0, 0, 1]
            last = behind if ordered else tied
            self.assertEqual(decoded["pairwiseAhead"], tied + ahead * 4 + last)
            for horizon in decoded["temporalTargets"].values():
                self.assertEqual(horizon[0][-3:], last)
            game["events"][2]["trace"]["decision"]["pairwiseAhead"][-3:] = ahead
            save(path, game)
            self.invoke("replay", "--input", path, error="contradict")

    def test_unselected_searches_advance_horizons_once_regardless_of_copies(self):
        path = self.base / "game.jsonl"
        self.invoke("selfplay", "--output", path, "--sizes", 4, "--games", 1, "--start-index", 5, "--visits", 8,
                    "--cheap-visits", 2, "--cheap-probability", 0.4, "--opening", 1)
        game = load(path)
        decoded = json.loads(self.invoke("replay", "--input", path, "--features"))
        searched = {i: e["trace"]["decision"] for i, e in enumerate(game["events"])
                    if "trace" in e and e["trace"]["decision"]["mode"] == "search"}
        cheap = {i for i, d in searched.items() if not d["full"]}
        self.assertTrue(cheap)
        self.assertTrue(any(searched[i]["copies"] > 1 for i in cheap))
        self.assertTrue(any(d["copies"] == 0 for d in searched.values()))
        self.assertTrue(all(d["inherited"] == 0 for d in searched.values()))
        self.assertTrue(all(("policies" in d) == (d["copies"] > 0) for d in searched.values()))
        rows = [(node, policy) for node, decision in searched.items()
                for _ in range(decision["copies"])
                for policy in decision.get("policies", [])]
        self.assertTrue(rows)
        self.assertEqual(decoded["samples"], len(rows))
        # Reconstruct all three probabilities in a fixed order even when the actor changes.
        result = game["utilities"][0]
        final = [int(result == v) for v in (1, 0, -1)]
        self.assertEqual(decoded["pairwiseAhead"], final)
        for i, (parent, policy) in enumerate(rows):
            for name, coeff in (("valueLong", .176), ("valueMedium", .056), ("valueShort", .016)):
                factor = 1 / (1 + 16 * coeff)
                expected = [0., 0., 0.]
                rest = 1.
                for node, decision in searched.items():
                    if node >= parent:
                        for j, p in enumerate(decision["pairwiseAhead"]):
                            expected[j] += rest * factor * p
                        rest *= 1 - factor
                actual = decoded["temporalTargets"][name][i]
                for j, p in enumerate(final):
                    self.assertAlmostEqual(actual[j], expected[j] + rest * p, places=6)
            actions = decoded["policyTargets"][i]
            for (_, p), saved in zip(actions, policy, strict=True):
                self.assertAlmostEqual(p, saved, places=7)
            self.assertAlmostEqual(sum(policy), 1., places=6)
            selected = game["events"][parent]["trace"]["path"][0]
            self.assertGreater(dict(actions)[selected], 0.)
