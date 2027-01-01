"""Collection, recovery, offline replay and paired evaluation through boards-ai."""

import copy
import json
from collections import Counter

from test_support import RunnerCase, lines, load, metrics as report_at, save, small_go, trajectory, weighted_choice


class Runs(RunnerCase):
    def test_min_rows_across_collections_and_resume(self):
        cfg = small_go()
        cfg["search"]["games"] = 1
        cfg["training"].update(validation=0, steps=2, batch=8)
        cfg["sources"]["gameConfigGenerator"]["rules"]["forcedPassOnly"] = True
        cfg["gameConfigMatcher"]["rules"]["forcedPassOnly"] = True
        run = self.train("threshold", cfg, "--min-rows", 4, "--verbosity", 0,
                         "--ply-bound-by-num-node", 2.5, 3.5)
        manifest = load(run / "run.json")
        source = manifest["settings"]["sources"]
        self.assertEqual(source["gameConfigGenerator"]["rules"]["moveBounds"], {
            "maxPlies": 3, "plyBoundByNumNode": {"kind": "uniform", "min": 2.5, "max": 3.5},
        })
        self.assertEqual(self.training_output, "")
        first = report_at(run, 1)
        self.assertEqual(first["dataset"]["windowRows"], 0)
        self.assertEqual(first["training"]["constraint"], "min rows")
        self.assertEqual(first["training"]["sampleLimit"], 0)
        self.assertIsNone(first["candidate"])
        self.assertEqual({p.name for p in (run / "trainer").iterdir()}, {"state.json", ".writer.lock"})

        # Six fresh rows exceed the four-row window. At three samples per
        # row the first update gets 12 samples, with no credit from waiting.
        self.train("threshold", None, "--iterations", 2, "--games-per-iteration", 2)
        self.assertIn("Restored iteration 1", self.training_output)
        self.assertIn("reloaded=3", self.training_output)
        self.assertEqual(self.training_output.count("stones=["), 2)
        self.assertIn("territories=[", self.training_output)
        self.assertIn("winners=[", self.training_output)
        self.assertNotIn("Inference ", self.training_output)
        second = report_at(run, 2)
        data = second["dataset"]
        self.assertEqual(data["totals"], dict(training=9, uniform=9, validation=0))
        self.assertEqual((data["windowRows"], data["freshTrainingRows"]), (4, 6))
        self.assertEqual(data["summary"]["rows"], 6)
        self.assertEqual(data["retained"]["training"], 4)
        self.assertEqual(data["rows"], [3, 3])
        metrics = second["training"]
        self.assertEqual((metrics["sampleLimit"], metrics["samples"]), (12, 12))
        # A progress read after step one must leave the complete fit intact.
        self.assertIn("Training progress", self.training_output)
        self.assertEqual(metrics["steps"], 2)
        # Both batches share one model limit, excluding the moving average.
        from architectures import create_model
        model = create_model(manifest["spec"])
        count = sum(p.numel() for p in model.parameters() if p.requires_grad)
        self.assertEqual(metrics["gradientNorm"]["parameters"], count)
        coefficient = manifest["settings"]["training"]["gradientClip"]
        self.assertEqual(coefficient, 0.01)
        self.assertAlmostEqual(metrics["gradientNorm"]["limit"], coefficient * count**0.5)
        self.assertNotIn("score", metrics["headSums"])
        for key in ("policy", "pairwiseAheadLoss", "scoreMarginPDF", "scoreMarginCDF",
                    "scorePDF", "scoreCDF", "ownership", "auxiliaryLoss"):
            mean = metrics["headSums"][key] / metrics["samples"]
            self.assertIn(f"{key}={mean:.5f}", self.training_output)
        self.assertEqual(second["collection"]["schedule"]["teacher"]["id"], "uniform")

        # Grow faster than the new data to recover a partial game and a
        # previously evicted game. Only the three network rows drive growth.
        self.train("threshold", None, "--iterations", 3, "--verbosity", 2,
                   "--taper-window-exponent", 1, "--expand-window-per-row", 2)
        self.assertIn("Inference ", self.training_output)
        self.assertIn("mean batch=", self.training_output)
        third = report_at(run, 3)
        data = third["dataset"]
        self.assertEqual(third["collection"]["schedule"]["teacherIteration"], 2)
        self.assertEqual(data["windowRows"], 10)
        self.assertEqual(data["retained"]["training"], 10)
        self.assertEqual(len(lines(run / "metrics.jsonl")), 3)
        self.assertEqual([len(lines(trajectory(run, n))) for n in (1, 2, 3)], [1, 2, 1])
        self.assertEqual({f.name for f in run.iterdir()},
                         {"run.json", "metrics.jsonl", "trainer", "trajectories", "models"})
        fit = third["training"]
        self.assertEqual(fit["learningRate"], metrics["learningRate"])
        self.assertEqual((fit["sampleLimit"], fit["samples"]), (9, 9))
        self.assertEqual(fit["averagedSteps"], fit["totalSteps"])

    def test_training_requires_an_explicit_match_for_every_source(self):
        cfg = small_go()
        matcher = cfg.pop("gameConfigMatcher")
        self.train("missing", cfg, error="gameConfigMatcher")
        cfg["gameConfigMatcher"] = matcher
        second = copy.deepcopy(cfg["sources"])
        second["gameConfigGenerator"]["rules"]["komi"][1] = 10.5
        cfg["sources"] = weighted_choice(cfg["sources"], second, weights=[999, 1])
        self.train("outside", cfg, error="Source 1: Generated komi[1] is outside gameConfigMatcher")

    def test_empty_collections_keep_teacher_and_advance_schedule(self):
        cfg = small_go()
        short = copy.deepcopy(cfg["sources"])
        short["gameConfigGenerator"]["rules"]["moveBounds"]["maxPlies"] = 1
        cfg["sources"] = weighted_choice(short, cfg["sources"])
        cfg["training"].update(validation=0, minRows=1)
        cfg["search"].update(games=1, opening=1)
        run = self.train("empty", cfg)
        self.assertIsNone(report_at(run, 1)["candidate"])
        self.assertFalse((run / "models/000001.onnx").exists())
        self.train("empty", None, "--iterations", 3)
        second, third = report_at(run, 2), report_at(run, 3)
        self.assertEqual(second["collection"]["schedule"]["teacherAge"], 1)
        self.assertEqual(third["candidate"], second["candidate"])
        self.assertEqual(third["collection"]["schedule"]["startIndex"], 2)
        self.assertEqual(third["collection"]["schedule"]["teacherIteration"], 2)
        self.assertEqual(third["training"]["totalSteps"], 1)
        self.assertEqual(third["matches"], [])
        # The final iteration saves the latest trained model even when it
        # earned no update. Collection 3 used it without an archived export.
        self.assertFalse((run / "models/000002.pt").exists())
        self.assertEqual((run / "models/000003.pt").read_bytes(), (run / "trainer/model.pt").read_bytes())
        inventory = json.loads(self.invoke("archive", run))
        self.assertEqual((inventory["games"], inventory["exports"]), (3, 1))
        trajectory(run, 1).write_bytes(b"short")
        self.invoke("archive", run, error="000001.jsonl")
        (run / "metrics.jsonl").unlink()
        self.invoke("archive", run, error="metrics.jsonl")

    def test_live_game_crosses_a_model_change_at_a_ply_boundary(self):
        cfg = small_go()
        long = cfg["sources"]
        long["gameConfigGenerator"]["rules"].update(forcedPassOnly=True, moveBounds={"maxPlies": 2})
        cfg["gameConfigMatcher"]["rules"]["forcedPassOnly"] = True
        short = copy.deepcopy(long)
        short["gameConfigGenerator"]["rules"]["moveBounds"]["maxPlies"] = 1
        # Draw 0 trains the first network. Draw 2 finishes before draw 1,
        # which then finishes its last ply alongside draw 3 on the next model.
        cfg["seed"] = 6  # The first four draws are short, long, short, short.
        cfg["sources"] = weighted_choice(short, long)
        cfg["search"]["games"] = 1
        cfg["training"].update(minRows=1, validation=0)
        run = self.train("handoff", cfg, "--games-per-worker", 2)
        # Fail the last export after writing new working weights. The last
        # committed weights must still be usable when resuming.
        blocker = run / "models/000003.pt"
        blocker.mkdir()
        self.train("handoff", None, "--iterations", 3, "--games-per-worker", 2, error="boards-ai")
        blocker.rmdir()
        self.assertEqual(load(run / "trainer/state.json")["iteration"], 2)
        self.assertFalse((run / "models/000002.pt").exists())
        self.assertTrue((run / "trainer/optimizer.pt").exists())
        raw = trajectory(run, 3)
        partial = raw.with_suffix(".partial")
        game = lines(partial)[0]
        self.assertEqual((game["index"], game["plies"], game["visits"]), (1, 2, [8]))
        self.assertEqual(game["teachers"][0]["model"], "trainer/model.pt")
        # Also simulate interruption after renaming a complete trajectory,
        # in the middle of appending its metrics and before state publication.
        partial.rename(raw)
        with (run / "metrics.jsonl").open("ab") as log:
            log.write(b'{"iteration":3')
        self.assertEqual(json.loads(self.invoke("archive", run))["iterations"], 2)
        self.train("handoff", None, "--iterations", 3)
        self.assertIn("Recovered 2 games   target=1   remaining=0", self.training_output)
        self.assertEqual(lines(raw)[0], game)
        self.invoke("replay", "--input", raw, "--audit", run / "run.json")
        second, third = report_at(run, 2), report_at(run, 3)
        for work, tasks, carried, live in [(second, [2], 0, 1), (third, [1, 3], 1, 0)]:
            attempt, = work["collection"]["attempts"]
            stats = attempt["runtime"]
            self.assertEqual((attempt["indices"], stats["carriedIn"], stats["inProgress"]),
                             (tasks, carried, live))
            # Work counts when played. Samples count once the whole game is finalized.
            self.assertEqual((stats["plies"], stats["visits"], stats["samples"]), (2, [8], 2 + carried - live))
        self.assertEqual(second["nextTask"], 3)
        self.assertEqual((third["games"], third["nextTask"]), (4, 4))
        self.assertEqual({p.name for p in (run / "trainer").iterdir()},
                         {"state.json", "model.pt", "optimizer.pt", ".writer.lock"})

    def test_repair_interrupted_out_of_order_collection(self):
        cfg = small_go()
        cfg["training"]["decay"] = 0.9
        run = self.train("repair", cfg, "--saves-every", 1, "--min-rows", 100)
        (self.base / "repair.json").unlink()
        manifest = load(run / "run.json")
        self.assertEqual(manifest["settings"]["training"]["savesEvery"], 1)
        self.assertTrue({"format", "versions", "device", "optimizer"}.isdisjoint(manifest))
        first = trajectory(run, 1)
        games = sorted(first.read_bytes().splitlines(keepends=True), key=lambda x: json.loads(x)["index"])
        # Recreate an interrupted first collection, before the first fit.
        state = run / "trainer/state.json"
        save(state, dict(load(state), iteration=0, games=0, nextTask=0, metricsBytes=0))
        save(first.with_suffix(".schedule.json"), report_at(run, 1)["collection"]["schedule"])
        first.unlink()
        partial = first.with_suffix(".partial")
        partial.write_bytes(games[3] + games[1] + games[0][:10])
        self.train("repair", None, "--iterations", 2, "--min-rows", 6, "--saves-every", 8,
                   "--full-visits", 7, "--games-per-iteration", 2, "--lr", 0.01,
                   "--training-batch", 1, "--games-per-worker", 2, "--puct-mode", "flat")
        self.assertIn("Recovered 2 games   target=4   remaining=2", self.training_output)
        self.assertEqual(self.training_output.count("stones=["), 4)
        self.assertEqual([r["index"] for r in lines(first)], [3, 1, 0, 2])
        # The interrupted assignment keeps its original player until it finishes.
        for iteration, mode in [(1, "sequential"), (2, "flat")]:
            games = lines(trajectory(run, iteration))
            self.assertEqual({g["teachers"][0]["search"]["puct"]["mode"] for g in games}, {mode})
        stats = report_at(run, 1)["collection"]
        self.assertEqual((stats["verifiedGames"], stats["gamesMissingTelemetry"]), (4, 2))
        self.assertEqual([a["indices"] for a in stats["attempts"]], [[1, 3], [0, 2]])
        self.assertFalse(partial.exists())
        self.assertFalse(list((run / "models").glob("000001.*")))
        self.assertIsNone(report_at(run, 1)["exported"])
        second = report_at(run, 2)
        plan = second["collection"]["schedule"]
        self.assertEqual((plan["startIndex"], plan["games"], plan["plan"]["visits"]), (4, 2, 7))
        training = second["training"]
        self.assertEqual(report_at(run, 1)["training"]["learningRate"], 0.01)
        self.assertAlmostEqual(training["learningRate"], 0.01 * cfg["training"]["decay"])
        self.assertEqual((training["totalSteps"], training["samples"]), (2, 1))
        self.assertEqual(load(run / "run.json"), manifest)
        self.assertEqual(load(state)["iteration"], 2)
        self.train("repair", None, "--iterations", 3)
        third = report_at(run, 3)["collection"]["schedule"]
        # One unfinished game was in RAM when the process exited. Retire its draw ID.
        self.assertEqual((third["startIndex"], third["games"]), (7, 4))
        self.assertEqual(lines(trajectory(run, 3))[0]["index"], 7)
        self.assertEqual(json.loads(self.invoke("archive", run))["games"], 10)

    def test_independent_action_rows_allow_an_exact_window_and_fractional_credit_on_restart(self):
        cfg = small_go()
        cfg["seed"] = 5
        rules = cfg["sources"]["gameConfigGenerator"]["rules"]
        rules.update(forcedPassOnly=True, moveBounds={"maxPlies": 2})
        rules["turns"][0]["stones"] = [1, 2]
        matcher = cfg["gameConfigMatcher"]["rules"]
        matcher["forcedPassOnly"] = True
        matcher["turns"][0] = rules["turns"][0]
        cfg["search"]["games"] = 1
        cfg["training"].update(validation=0, minRows=2, expandWindowPerRow=0,
                               samplesPerFresh=0.75, sampleBy="game", averageDecay=0)
        weights = [0.7, 0.1, 0.2, 0.3]
        run = self.train("actions", cfg, "--separate-value-weights", *weights,
                         "--gradient-clip", 1e-6)
        first = report_at(run, 1)
        dataset = first["dataset"]
        # Site and color have independent searches. Retain just the last two of three.
        self.assertEqual(dataset["rows"], [3])
        self.assertEqual((dataset["windowRows"], dataset["retained"]["training"]), (2, 2))
        self.assertEqual(first["training"]["samples"], 1)
        self.assertEqual(first["training"]["carriedRows"], 0.5)
        self.assertFalse((run / "data").exists())
        self.train("actions", None, "--iterations", 2)
        second = report_at(run, 2)
        self.assertEqual(second["dataset"]["retained"]["training"], 2)
        self.assertEqual(len(list((run / "trajectories").iterdir())), 2)
        metrics = second["training"]
        self.assertEqual((metrics["steps"], metrics["samples"]), (1, 2))
        heads = metrics["headSums"]
        self.assertEqual(load(run / "run.json")["settings"]["training"]["separateValueWeights"], weights)
        names = ("pairwiseAhead", "valueLong", "valueMedium", "valueShort")
        value = sum(w * heads[h] for w, h in zip(weights, names, strict=True))
        self.assertAlmostEqual(heads["pairwiseAheadLoss"], value, places=5)
        weighted = (heads["policy"] + value + heads["scoreMarginPDF"] + heads["scoreMarginCDF"]
                    + heads["scorePDF"] + heads["scoreCDF"]
                    + cfg["training"]["ownership"] * heads["ownership"] + heads["auxiliaryLoss"])
        self.assertAlmostEqual(weighted / metrics["samples"], metrics["loss"], places=5)
        self.assertEqual(metrics["batches"], [dict(rows=2, count=1)])
        gradient = metrics["gradientNorm"]
        self.assertAlmostEqual(gradient["limit"], 1e-6 * gradient["parameters"]**0.5)
        self.assertEqual(gradient["clipped"], 1)
        self.assertIn(metrics["uniqueDecisions"], (1, 2))
        import onnx
        metadata = onnx.load(run / "models/000002.onnx").metadata_props
        model = json.loads(next(p.value for p in metadata if p.key == "boards"))
        self.assertEqual(model["gameConfigMatcher"], load(run / "run.json")["spec"]["gameConfigMatcher"])
        provenance = json.loads(next(p.value for p in metadata if p.key == "boards.training"))
        self.assertEqual(provenance["drawsThisRun"], 3)

    def test_game_split_and_zero_weight_ownership_transfer(self):
        import torch
        cfg = small_go()

        def rectangle(width):
            generator = copy.deepcopy(cfg["sources"]["gameConfigGenerator"])
            generator["board"]["source"] = f"rectB({width}, 4);"
            return generator

        cfg["gameConfigMatcher"]["board"]["clegList"] = '["rectB(5, 4);", "rectB(6, 4);"];'
        cfg["sources"] = weighted_choice(*(dict(gameConfigGenerator=rectangle(n)) for n in (4, 5)))
        cfg["training"].update(minRows=9, sampleBy="decision")
        parent = self.train("coverage", cfg)
        first = parent / "models/000001.pt"
        report = report_at(parent, 1)
        dataset = report["dataset"]
        self.assertEqual(dataset["totals"], dict(training=9, uniform=9, validation=3))
        coverage = dataset["coverage"]
        manifest = load(parent / "run.json")
        for key in ("settings", "spec"):
            self.assertEqual(manifest[key]["gameConfigMatcher"]["board"],
                             {"cleg": ["rectB(4, 4);", "rectB(5, 4);", "rectB(6, 4);"]})
        described = json.loads(self.invoke("describe", "--config", parent / "run.json"))["spec"]
        self.assertEqual(described["gameConfigMatcher"], manifest["spec"]["gameConfigMatcher"])
        # Both board sizes have two games. Only one game enters validation.
        self.assertCountEqual([(s["train"], s["valid"]) for s in coverage["sources"]], [(2, 0), (1, 1)])
        # The optimizer step limit still caps actual draws below the row allowance.
        self.assertEqual(report["training"]["sampleLimit"], 27)
        self.assertEqual(report["training"]["samples"], 2)
        self.assertEqual(report["training"]["constraint"], "step limit")
        valid = report["validation"]
        self.assertEqual(valid["overall"]["rows"], 1)
        self.assertGreater(valid["overall"]["uniformPolicy"], 0)
        self.assertNotIn("score", valid["overall"])
        self.assertGreaterEqual(valid["overall"]["scorePDF"], 0)
        phases = [v for k, v in valid.items() if k.startswith("phase.")]
        self.assertEqual(sum(s["rows"] for s in phases), valid["overall"]["rows"])
        self.assertTrue(all("valueShort" in s and "valueShortFinal" in s for s in phases))
        cfg["training"]["ownership"] = 0
        cfg["network"]["ownershipHead"] = False
        self.train("changed-head", cfg, "--warm-start", first, error="network.ownershipHead")
        cfg["network"]["ownershipHead"] = True
        detached = self.base / "weights.pt"
        detached.write_bytes(first.read_bytes())
        child = self.train("zero", cfg, "--warm-start", detached)
        self.assertEqual(report_at(child, 1)["collection"]["schedule"]["teacher"]["model"], "trainer/initial.pt")

        def head(path):
            weights = torch.load(path, weights_only=True)["weights"]
            return {name: w for name, w in weights.items() if name.startswith("heads.auxiliary.ownership.")}

        original = head(first)
        self.assertTrue(original)
        torch.testing.assert_close(head(child / "models/000001.pt"), original, rtol=0, atol=0)
        checkpoint = torch.load(child / "trainer/optimizer.pt", weights_only=True)
        live = {k: v for k, v in checkpoint["live"].items() if k.startswith("heads.auxiliary.ownership.")}
        torch.testing.assert_close(live, original, rtol=0, atol=0)
        self.assertEqual(set(checkpoint), {"live", "optimizer", "averagedSteps"})

    def test_offline_union_preserves_explicit_partitions_and_source_indices(self):
        cfg = small_go()
        source = cfg["sources"]
        cfg["sources"] = weighted_choice(source, source, weights=[2, 1])
        cfg["search"]["games"] = 6
        cfg["training"]["minRows"] = 5
        parent = self.train("producer", cfg)
        saved = report_at(parent, 1)["dataset"]
        raw = trajectory(parent, 1)
        model = parent / "models/000001.pt"
        restricted = copy.deepcopy(cfg)
        restricted["gameConfigMatcher"]["rules"]["maxPlies"] = {"kind": "oneOf", "values": [7]}
        for item in restricted["sources"]["values"]:
            item["gameConfigGenerator"]["rules"]["moveBounds"]["maxPlies"] = 7
        self.train("outside-import", restricted, "--retrain", raw, error="does not match this go setup")
        # A raw iteration and its retained window can overlap. Preserve the
        # producer's split, source indices and all prefixes of raw games.
        cfg["sources"] = source
        cfg["seed"] += 1
        cfg["training"]["validation"] = 0
        window = ["--retrain-window", parent, 1]
        child = self.train("warm", cfg, "--warm-start", model, "--retrain", raw, raw, *window)
        data = report_at(child, 1)["dataset"]
        self.assertEqual(lines(trajectory(child, 1)), lines(raw))
        self.assertEqual(data["rows"], saved["rows"])
        self.assertEqual(data["validationGames"], saved["validationGames"])
        starts = Counter(record["origin"]["source"] for record in lines(raw))
        self.assertEqual(set(starts), {0, 1})
        self.assertEqual({s["source"]: s["fresh"] for s in data["coverage"]["sources"]}, starts)
        other = self.train("all-train", cfg, "--retrain", raw)
        self.train("split-conflict", cfg, *window, "--retrain-window", other, 1, error="Conflicting partitions")
        cfg["encoderOptions"]["pastOccu"] = 4
        self.train("incompatible", cfg, "--warm-start", model, error="encoderOptions.pastOccu")
        cfg["network"] = dict(kind="residual-cnn-v2", width=8, layers=1)
        cfg["grid"] = dict(sideLens=[4, 4])
        cnn = self.train("cnn", cfg, *window, *window)
        converted = report_at(cnn, 1)["dataset"]
        results = self.invoke("replay", "--input", raw, "--features", "--learner", cnn / "run.json")
        replay = json.loads(results.splitlines()[0])
        for field in ("grid", "encoderOptions", "layout"):
            self.assertEqual(replay["contract"][field], load(cnn / "run.json")["spec"][field])
        self.assertEqual(converted["retained"], saved["retained"])
        self.assertLess(sum(converted["rows"]), sum(saved["rows"]))
        self.assertEqual(len(converted["rows"]), len(lines(trajectory(cnn, 1))))
        for game in lines(trajectory(cnn, 1)):
            self.assertIn(game, lines(raw))
        bad = self.base / "conflict.jsonl"
        save(bad, dict(lines(raw)[0], seed=11))
        self.train("conflict", cfg, "--retrain", raw, bad, error="Different records")
        save(bad, dict(lines(raw)[1], rulesVersion="invalid"))
        rejected = self.train("rejected", cfg, "--retrain", raw, raw, bad, error="conflict.jsonl")
        diagnostic = load(trajectory(rejected, 1).with_suffix(".rejected.json"))
        self.assertEqual((diagnostic["path"], diagnostic["accepted"]), (str(bad), 6))
        self.assertEqual(load(rejected / "trainer/state.json")["iteration"], 0)

    def test_distinct_games_from_one_saved_position_split_independently(self):
        cfg = small_go()
        run = self.train("original", cfg)
        raw = trajectory(run, 1)
        game = lines(raw)[0]
        saved = self.base / "saved.json"
        replay = self.invoke("replay", "--input", raw, "--features", "--past-occu", 4)
        deeper = json.loads(replay.splitlines()[0])
        self.assertEqual(deeper["contract"]["encoderOptions"], {**cfg["encoderOptions"], "pastOccu": 4})
        self.assertEqual(deeper["utilities"], game["utilities"])
        self.invoke("replay", "--input", raw, "--extract", game["index"], saved)
        tree = dict(load(saved), head=0)
        shorter = copy.deepcopy(tree)
        shorter["tree"]["nodes"].pop()
        cfg["sources"] = weighted_choice(dict(savedGame=shorter), dict(savedGame=tree))
        branch = self.train("branch", cfg)
        self.assertEqual({g["origin"]["source"] for g in lines(trajectory(branch, 1))}, {0, 1})
        data = report_at(branch, 1)["dataset"]
        self.assertGreater(data["retained"]["training"], 0)
        self.assertGreater(data["retained"]["validation"], 0)

    def test_forced_first_turn_ends_the_opening_for_both_algorithms(self):
        game = small_go()["sources"]["gameConfigGenerator"]
        game["rules"].update(globalLimits=[0, None], moveBounds={"maxPlies": 2}, forcedPassOnly=True)
        config, path = self.base / "forced.json", self.base / "match.jsonl"
        save(config, game)
        self.invoke("match", "--config", config, "--output", path, "--games", 2, "--opening", 0,
                    "--visits", 3, "--against", "random")
        result = json.loads(self.invoke("evaluate", path))["overall"]
        self.assertEqual((result["pairs"], result["decisions"]), (1, [1, 2]))

    def test_opening_only_pairs_cannot_pass_and_sampler_decisions_count(self):
        cfg = small_go()
        cfg["sources"] = weighted_choice(cfg["sources"], cfg["sources"], weights=[2, 1])
        cfg["evaluation"] = dict(pairs=2, visits=3, opening=4, opponents={"random-no-eye-fill": dict(threshold=0)},
                                 incumbent=dict(threshold=0))
        run = self.train("short", cfg)
        self.assertEqual({p.name for p in run.glob("*.json")}, {"run.json"})
        work = run / "matches"
        manifest = report_at(run, 1)
        self.assertIsNone(manifest["incumbent"])
        self.assertIs(manifest["promoted"], False)
        result, = manifest["matches"]
        self.assertIsNone(result["adjustedScore"])
        score = result["scores"]["overall"]
        self.assertEqual((score["pairs"], score["automaticGames"], score["score"]), (0, 4, None))
        # Standalone play and audits read the appropriate source weights from the saved run.
        settings = run / "run.json"
        self.assertEqual(load(settings)["settings"]["sources"], cfg["sources"])
        play = self.base / "play.jsonl"
        self.invoke("selfplay", "--config", settings, "--output", play, "--games", 3, "--visits", 3,
                    "--games-per-worker", 2)
        records = sorted(map(json.loads, play.read_bytes().splitlines()), key=lambda r: r["index"])
        self.assertEqual([r["origin"]["source"] for r in records], [1, 1, 1])
        paired = (work / result["path"]).read_bytes()
        matches = sorted(map(json.loads, paired.splitlines()), key=lambda r: r["index"])
        self.assertEqual([r["origin"]["source"] for r in matches], [0, 0, 1, 1])
        # A single audit switches schedules by task type, even out of order.
        mixed = self.base / "mixed.jsonl"
        mixed.write_bytes(b"\n".join(reversed((play.read_bytes() + paired).splitlines())) + b"\n")
        self.invoke("replay", "--input", mixed, "--audit", settings)
        path = self.base / "one.jsonl"
        self.invoke("match", "--output", path, "--config", settings, "--model", run / "models/000001.onnx",
                    "--against", "random-no-eye-fill", "--opening", 2, "--visits", 3, "--games", 2, "--start-index", 2)
        scored = json.loads(self.invoke("evaluate", path))["overall"]
        self.assertEqual((scored["pairs"], scored["decisions"]), (1, [1, 1]))
        self.assertIsNone(scored["fixedMixSE"])
        # Within-source scores can be constant even with large differences between sources.
        games = [json.loads(line) for line in path.read_bytes().splitlines()]
        self.assertEqual([g["origin"]["source"] for g in games], [1, 1])
        with path.open("w", encoding="utf-8") as out:
            for i in range(8):
                game = games[i % 2]
                game["index"] = i
                game["origin"]["source"] = i // 4
                game["result"]["winners"] = [game["seatPlayers"].index(i // 4)]
                print(json.dumps(game), file=out)
        fixed = json.loads(self.invoke("evaluate", path))["overall"]
        self.assertEqual((fixed["score"], fixed["fixedMixSE"]), (0.5, 0))
        self.assertGreater(fixed["pairedSE"], 0)
        self.assertEqual(json.loads(self.invoke("archive", run))["matches"], 1)
        (work / result["path"]).write_bytes(b"")
        self.invoke("archive", run, error=result["path"])

    def test_resume_loads_reference_from_configured_path(self):
        cfg = small_go()
        ref = self.train("reference", cfg, "--score-utility-multiplier", 0) / "models/000001.pt"
        cfg["search"]["teacherPolicy"] = "promoted"
        reference = dict(puct=dict(mode="flat"), utility=dict(dynamicScoreFraction=0.25))
        cfg["evaluation"] = dict(pairs=1, visits=2, opening=0, incumbent=dict(threshold=0),
                                 opponents={str(ref): dict(threshold=0, search=reference)},
                                 candidate=dict(utility=dict(dynamicScoreFraction=0.5)))
        run = self.train("against", cfg, "--iterations", 2)
        match = run / "matches" / report_at(run, 1)["matches"][0]["path"]
        self.invoke("replay", "--input", match)
        for game in lines(match):
            a, b = (player["search"] for player in game["teachers"])
            self.assertEqual((a["puct"]["mode"], b["puct"]["mode"]), ("sequential", "flat"))
            self.assertEqual((a["utility"]["dynamicScoreFraction"], b["utility"]["dynamicScoreFraction"]),
                             (0.5, 0.25))
            self.assertEqual(game["utility"]["scoreUtilityMultiplier"], 1)
            self.assertNotIn("modelUtility", game["teachers"][0])
            self.assertEqual(game["teachers"][1]["modelUtility"]["scoreUtilityMultiplier"], 0)
        # An unarchived promotion is both the next teacher and an ONNX opponent.
        self.assertFalse(list((run / "models").glob("000001.*")))
        self.assertIs(report_at(run, 1)["promoted"], True)
        self.assertEqual(report_at(run, 2)["collection"]["schedule"]["teacherIteration"], 1)
        self.assertEqual(report_at(run, 2)["matches"][1]["opponent"], "incumbent")
        self.assertTrue((run / "trainer/incumbent.onnx").exists())
        ref.write_bytes((run / "models/000002.pt").read_bytes())
        self.train("against", None, "--iterations", 3, "--dynamic-score-fraction", 1)
        self.assertEqual(lines(trajectory(run, 3))[-1]["teachers"][0]["search"]["utility"]["dynamicScoreFraction"], 1)
        self.assertEqual(report_at(run, 3)["matches"][0]["opponent"], str(ref))
        match = run / "matches" / report_at(run, 3)["matches"][0]["path"]
        self.assertEqual(lines(match)[0]["teachers"][0]["search"]["utility"]["dynamicScoreFraction"], 0.5)
        self.assertNotIn("modelUtility", lines(match)[0]["teachers"][1])
        self.assertEqual(json.loads(self.invoke("archive", run))["exports"], 2)
