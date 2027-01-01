"""Search settings and replay target semantics."""

import json

from test_support import RunnerCase, lines, load, metrics, save, small_go, trajectory


def roots(record):
    return [root for event in record["events"] for root in event.get("trace", {}).get("roots", [])]


class Targets(RunnerCase):
    def test_future_actions_skip_chance_but_keep_optional_finish_without_an_encoder(self):
        source, path = self.base / "quantum.json", self.base / "game.jsonl"
        save(source, dict(game="quantum-go", board=dict(kind="cleg", source="rectB(3,3);", sampling="fixed", seed=1),
                          rules=dict(groupSizes=[1, 2], touchAutocollapse=False, resolution="random")))
        self.invoke("selfplay", "--config", source, "--output", path, "--games", 1, "--visits", 4,
                    "--cheap-probability", 0, "--reduce-visits", "false",
                    "--policy-surprise-data-weight", 0, "--value-surprise-data-weight", 0)
        record = load(path)
        self.assertTrue(any(e["rule"]["kind"] == "chance" for e in record["events"]))
        # This game can finish a group after one site or choose a second
        # site. After two sites the trailing Finish is compulsory.
        choices = [root["action"] for root in roots(record)]
        self.assertIn(9, choices)
        rows = json.loads(self.invoke("replay", "--input", path, "--future-actions", 1))["policyTargets"]
        for i, ((current, following), action) in enumerate(zip(rows, choices, strict=True)):
            self.assertGreater(dict(current)[action], 0)
            self.assertEqual(following, rows[i + 1][0] if i + 1 < len(rows) else [])

    def test_future_boards_and_seat_scores_use_the_whole_played_line(self):
        source, path = self.base / "go.json", self.base / "game.jsonl"
        game = small_go()["sources"]["gameConfigGenerator"]
        game["board"]["source"] = "rectB(7, 7);"
        game["rules"].update(moveBounds={"maxPlies": 36}, forcedPassOnly=True, allowSuicide=False)
        game["rules"]["turns"][0]["stones"] = [1, 2]
        save(source, game)
        self.invoke("selfplay", "--config", source, "--output", path, "--games", 1, "--model", "default",
                    "--visits", 12, "--cheap-probability", 0, "--reduce-visits", "false",
                    "--policy-surprise-data-weight", 0, "--value-surprise-data-weight", 0)
        record = load(path)
        searches = roots(record)
        data = json.loads(self.invoke("replay", "--input", path, "--features", "--future-actions", 2))
        # One choice of site, one of color, then a forced Finish. From
        # the second row the next site is already the first future action.
        policies = data["policyTargets"]
        self.assertEqual(len(policies[0][0]), 49)
        self.assertEqual(len(policies[0][1]), 2)
        self.assertTrue(all(p > 0 for _, p in policies[0][1]))
        self.assertEqual([s["visits"] for s in searches[:2]], [12, 12])
        for i, window in enumerate(policies):
            self.assertEqual(window, [policies[j][0] if j < len(policies) else [] for j in range(i, i + 3)])
        # The first move has two rows. Look ahead by plies, then compare
        # with an independently encoded observation, including captures.
        inputs = data["contract"]["layout"]["inputs"]["vertex"]
        self.assertEqual(inputs[:2], ["stoneOccupancy.1", "stoneOccupancy.2"])
        for distance in (8, 32):
            row = sum(len(e["trace"]["roots"]) for e in record["events"][:distance])
            nodes = data["features"][row]["nodes"]
            expected = [nodes[i] + 2 * nodes[i + 1] for i in range(0, len(nodes), len(inputs))]
            actual = data["futureOccupancy"][str(distance)]
            self.assertEqual(actual[:2], [expected, expected])
            self.assertEqual(actual[-1], [v if v <= 2 else 0 for v in record["ownership"]])
        for horizon, coefficient in zip(data["temporalScores"][0], (.176, .056, .016), strict=True):
            alpha = 1 / (1 + 49 * coefficient)
            for seat, final in enumerate(data["scores"]):
                expected = sum(alpha * (1-alpha)**t * d["scores"][seat] for t, d in enumerate(searches))
                self.assertAlmostEqual(horizon[seat], expected + (1-alpha)**len(searches) * final, places=4)
        # A uniform teacher can leave a score unavailable. Only earlier
        # targets and this search depend on the missing value.
        del searches[1]["scores"]
        save(path, record)
        masked = json.loads(self.invoke("replay", "--input", path, "--features"))
        self.assertEqual(masked["temporalScores"][:2], [None] * 2)
        self.assertEqual(masked["temporalScores"][2:], data["temporalScores"][2:])

    def test_search_settings_are_saved_and_checked(self):
        config = small_go()
        self.train("no-margins", config, "--score-margin-pdf", 0, "--score-margin-cdf", 0,
                   error="Search requires a trained score margin distribution")
        self.train("no-scores", config, "--score-pdf", 0, "--score-cdf", 0,
                   error="Per-seat scores require a trained prediction")
        config["search"]["sampling"] = dict(reducedVisitsMin=3, reduceVisitsThresholdLookback=1)
        run = self.train("settings", config, "--root-noise-weight", 0, "--full-visits", 21,
                         "--min-rows", 1, "--policy-surprise-data-weight", 0.6, "--use-search-value-surprise",
                         "--forced-playouts", 1.5, "--value-targets", "blend", "--policy-log-factor", 4.5,
                         "--policy-weight", 1.25, "--punish-early-resign", "--score-utility-multiplier", 0.25,
                         "--dynamic-score-fraction", 0.75, "--dynamic-center-scale", 0.5,
                         "--auxiliary-targets", "null")
        cfg = load(run / "run.json")["settings"]
        search = cfg["search"]
        self.assertEqual(search["visits"], 21)
        self.assertEqual(search["utility"], dict(dynamicScoreFraction=0.75,
                                                  dynamicCenterZeroWeight=0.2, dynamicCenterScale=0.5))
        self.assertEqual(search["exploration"]["rootNoiseWeight"], 0)
        self.assertEqual(search["exploration"]["forcedPlayouts"], 1.5)
        self.assertEqual(cfg["training"]["policyLogFactor"], 4.5)
        self.assertEqual(cfg["training"]["policyWeight"], 1.25)
        self.assertFalse(cfg["network"]["heads"]["temporal"])
        self.assertIsNone(cfg["training"]["auxiliaryTargets"])
        self.assertEqual(cfg["training"]["scalarScoreWeight"], 0)
        self.assertFalse(cfg["network"]["heads"]["scalarScore"])
        self.assertTrue(cfg["network"]["heads"]["scoreDistribution"])
        self.assertIn("scorePDF", metrics(run, 1)["training"]["headSums"])
        self.assertNotIn("auxiliaryLoss", metrics(run, 1)["training"]["headSums"])
        self.assertEqual(cfg["network"]["heads"]["futurePlies"], [])
        self.assertFalse(cfg["network"]["heads"]["utility"])
        self.assertIn("scoreMarginPDF", metrics(run, 1)["training"]["headSums"])
        decoded = json.loads(self.invoke("replay", "--input", trajectory(run, 1), "--features",
                                         "--learner", run / "run.json").splitlines()[0])
        self.assertIn("scoreMargins", decoded)
        self.assertTrue(all(len(window) == 1 for window in decoded["policyTargets"]))
        self.assertFalse({"temporalScores", "futureOccupancy",
                          "varianceTime"} & decoded.keys())
        games = lines(trajectory(run, 1))
        record = games[0]
        data = metrics(run, 1)["dataset"]
        samples = [sum(root["copies"] for root in roots(game)) for game in games]
        self.assertEqual(data["rows"], samples)
        self.assertEqual(sum(samples), data["summary"]["rows"])
        self.assertEqual(record["utility"], {"punishEarlyResign": True, "scoreUtilityMultiplier": 0.25})
        self.assertEqual(cfg["utility"], record["utility"])
        self.assertEqual(load(run / "run.json")["spec"]["utility"], record["utility"])
        # A standalone neural teacher carries its objective, even without the run settings.
        game = self.base / "neural.jsonl"
        source = self.base / "source.json"
        save(source, cfg["sources"]["gameConfigGenerator"])
        args = ("--config", source, "--model", run / "models/000001.onnx", "--games", 1, "--visits", 2)
        self.invoke("selfplay", *args, "--output", game, "--record-scores", "false",
                    "--dynamic-score-fraction", 1)
        standalone = load(game)
        self.assertEqual(standalone["teachers"][0]["search"]["utility"]["dynamicScoreFraction"], 1)
        self.assertEqual(standalone["utility"], record["utility"])
        self.assertFalse(any("scores" in root for root in roots(standalone)))
        self.invoke("selfplay", *args, "--output", self.base / "conflict.jsonl",
                    "--score-utility-multiplier", 1, error="conflict")
        plan = record["plan"]
        self.assertEqual(plan["kind"], "selfPlay")
        self.assertEqual(record["teachers"][0]["search"], {k: search[k] for k in ("puct", "utility")})
        self.assertEqual(plan["exploration"], search["exploration"])
        self.assertEqual(plan["sampling"], search["sampling"])
        self.assertEqual(plan["sampling"]["reducedVisitsMin"], 3)
        self.assertEqual(plan["sampling"]["policySurpriseDataWeight"], 0.6)
        self.assertEqual(plan["sampling"]["valueSurpriseDataWeight"], 0.1)
        self.assertTrue(plan["sampling"]["useSearchValueSurprise"])
        self.train("settings", None, "--min-rows", 0, error="--min-rows")
        self.train("invalid", small_go(), "--root-noise-concentration", 0, error="concentration")
        self.train("invalid", small_go(), "--policy-log-factor", 1, error="policyLogFactor")
        self.train("invalid", small_go(), "--policy-weight=-1", error="policyWeight")
        self.train("invalid", small_go(), "--future-actions", "1", error="--future-actions")
        self.train("invalid", small_go(), "--future-actions", "[0]", error="futureActions")

    def test_go_pair_order_and_resignation_history(self):
        # No stone scores, so even random play must leave the active seats tied.
        generator = small_go()["sources"]["gameConfigGenerator"]
        neutral = dict(type="preset", method="area", owners=[[False] * 4 for _ in range(2)])
        generator["rules"].update(seatCount=4, scoring=neutral, komi=[0, 0, 2.25, 1])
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
            self.assertEqual(decoded["scores"], [0, 0, 2.25, 1])
            self.assertEqual(decoded["scoreMargins"], [0, -2.25, -1, -2.25, -1, 1.25])
            self.assertEqual(decoded["scoreScale"], 2 / 16)
            # A resigned seat has zero static payoff, regardless of its komi.
            self.assertEqual(decoded["utilities"], [0.5, 0.5, -0.75, -0.25] if ordered else [0.5, 0.5, -0.5, -0.5])
            ahead, tied, behind = [1, 0, 0], [0, 1, 0], [0, 0, 1]
            last = behind if ordered else tied
            self.assertEqual(decoded["pairwiseAhead"], tied + ahead * 4 + last)
            for horizon in decoded["temporalTargets"].values():
                self.assertEqual(horizon[0][-3:], last)
            roots(game)[0]["pairwiseAhead"][-3:] = ahead
            save(path, game)
            self.invoke("replay", "--input", path, error="contradict")

    def test_unselected_searches_advance_horizons_once_regardless_of_copies(self):
        path = self.base / "game.jsonl"
        self.invoke("selfplay", "--output", path, "--sizes", 4, "--games", 1, "--start-index", 6, "--visits", 8,
                    "--cheap-visits", 2, "--cheap-probability", 0.4, "--opening", 1)
        game = load(path)
        decoded = json.loads(self.invoke("replay", "--input", path, "--features", "--future-actions", 4))
        policies_only = json.loads(self.invoke("replay", "--input", path, "--future-actions", 4))
        self.assertEqual(policies_only["policyTargets"], decoded["policyTargets"])
        searched = roots(game)
        self.assertTrue(any(d["copies"] > 1 and not d["full"] for d in searched))
        self.assertTrue(all(d["visits"] > 0 for d in searched))
        rows = [(i, root["policy"]) for i, root in enumerate(searched) for _ in range(root["copies"])]
        self.assertTrue(rows)
        self.assertEqual(decoded["samples"], len(rows))
        # Forced sites and passes are absent. A zero-copy search still supplies a future policy.
        self.assertTrue(any(a["copies"] and not b["copies"] for a, b in zip(searched, searched[1:])))
        for (parent, _), window in zip(rows, decoded["policyTargets"], strict=True):
            expected = [d["policy"] for d in searched[parent:parent + 5]]
            self.assertEqual([[p for _, p in row] for row in window], expected + [[]] * (5 - len(expected)))
        # Reconstruct all three probabilities in a fixed order even when the actor changes.
        result = game["utilities"][0]
        final = [int(result == v) for v in (1, 0, -1)]
        self.assertEqual(decoded["pairwiseAhead"], final)
        advantage = [d["pairwiseAhead"][0] - d["pairwiseAhead"][2] for d in searched]
        for i, (parent, policy) in enumerate(rows):
            values = advantage[parent:] + [result]
            timing = sum(k * (b-a)**2 for k, (a, b) in enumerate(zip(values, values[1:]), 1))
            self.assertAlmostEqual(decoded["varianceTime"][i][0], timing, places=4)
            for name, coeff in (("valueLong", .176), ("valueMedium", .056), ("valueShort", .016)):
                factor = 1 / (1 + 16 * coeff)
                expected = [0., 0., 0.]
                rest = 1.
                for decision in searched[parent:]:
                    for j, p in enumerate(decision["pairwiseAhead"]):
                        expected[j] += rest * factor * p
                    rest *= 1 - factor
                actual = decoded["temporalTargets"][name][i]
                for j, p in enumerate(final):
                    self.assertAlmostEqual(actual[j], expected[j] + rest * p, places=6)
            actions = decoded["policyTargets"][i][0]
            for (_, p), saved in zip(actions, policy, strict=True):
                self.assertAlmostEqual(p, saved, places=7)
            self.assertAlmostEqual(sum(policy), 1., places=6)
            selected = searched[parent]["action"]
            self.assertGreater(dict(actions)[selected], 0.)
