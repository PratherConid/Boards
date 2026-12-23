"""Collection, recovery, offline replay and paired evaluation through boards-ai."""

import copy
import json

from test_support import RunnerCase, load, save, small_go


class Runs(RunnerCase):
    def test_min_rows_across_collections_and_resume(self):
        cfg = small_go()
        cfg["search"]["games"] = 1
        cfg["training"].update(validation=0, steps=2)
        cfg["sources"][0]["gameConfigGenerator"]["rules"]["forcedPassOnly"] = True
        cfg["gameConfigMatcher"]["forcedPassOnly"]["values"] = [True]
        run = self.train("threshold", cfg, "--min-rows", 4, "--verbosity", 0,
                         "--ply-bound-by-num-node", 2.5, 3.5)
        source, = load(run / "run.json")["settings"]["sources"]
        self.assertEqual(source["gameConfigGenerator"]["rules"]["moveBounds"], {
            "maxPlies": 3, "plyBoundByNumNode": {"kind": "uniform", "min": 2.5, "max": 3.5},
        })
        self.assertEqual(self.training_output, "")
        first = run / "i-000001"
        self.assertEqual(load(first / "dataset.json")["windowRows"], 0)
        self.assertEqual(load(first / "metrics.json")["training"]["constraint"], "min rows")
        self.assertIsNone(load(first / "manifest.json")["candidate"])
        self.assertEqual({p.name for p in (run / "trainer").iterdir()}, {"state-000001.json"})

        # Finish the entire second collection. All nine rows count for the
        # first allowance, even though only the latest four can be drawn.
        self.train("threshold", None, "--iterations", 2, "--games-per-iteration", 2)
        self.assertIn("Restored iteration 1", self.training_output)
        self.assertIn("reloaded=3", self.training_output)
        self.assertEqual(self.training_output.count("stones=["), 2)
        self.assertIn("territories=[", self.training_output)
        self.assertIn("winners=[", self.training_output)
        self.assertNotIn("Inference ", self.training_output)
        second = run / "i-000002"
        data = load(second / "dataset.json")
        self.assertEqual(data["totals"], dict(training=9, uniform=9, validation=0))
        self.assertEqual((data["windowRows"], data["freshTrainingRows"]), (4, 6))
        self.assertEqual(data["summary"]["rows"], 6)
        self.assertEqual(sum(g["retained"]["prefixes"]["0"]["rows"] for g in data["games"]), 4)
        self.assertEqual([(g["id"], g["retained"]["firstDecision"]) for g in data["games"]], [(1, 2), (2, 0)])
        metrics = load(second / "metrics.json")["training"]
        self.assertEqual(metrics["sampleLimit"], 9)
        # A progress read after step one must leave the complete fit intact.
        self.assertIn("Training progress", self.training_output)
        self.assertEqual(metrics["steps"], 2)
        for key in ("policy", "valueLoss", "ownership"):
            mean = metrics["headSums"][key] / metrics["effectiveWeight"]
            self.assertIn(f"{key}={mean:.5f}", self.training_output)
        self.assertEqual(load(second / "collection.json")["teacher"]["id"], "uniform")

        # Grow faster than the new data to recover a partial game and a
        # previously evicted game. Only the three network rows drive growth.
        self.train("threshold", None, "--iterations", 3, "--verbosity", 2,
                   "--taper-window-exponent", 1, "--expand-window-per-row", 2)
        self.assertIn("Inference ", self.training_output)
        self.assertIn("mean batch=", self.training_output)
        third = run / "i-000003"
        data = load(third / "dataset.json")
        self.assertEqual(load(third / "collection.json")["teacherIteration"], 2)
        self.assertEqual(data["windowRows"], 10)
        self.assertEqual([(g["id"], g["retained"]["rows"]) for g in data["games"]], [(0, 1), (1, 3), (2, 3), (3, 3)])
        fit = load(third / "metrics.json")["training"]
        self.assertEqual(fit["sampleLimit"], 9)
        self.assertEqual(fit["averagedSteps"], fit["totalSteps"])

    def test_training_requires_an_explicit_match_for_every_source(self):
        cfg = small_go()
        matcher = cfg.pop("gameConfigMatcher")
        self.train("missing", cfg, error="gameConfigMatcher")
        cfg["gameConfigMatcher"] = matcher
        second = copy.deepcopy(cfg["sources"][0])
        second["gameConfigGenerator"]["rules"]["komi"][1] = 10.5
        cfg["sources"].append(second)
        self.train("outside", cfg, error="Source 1: Generated komi[1] is outside gameConfigMatcher")

    def test_empty_collections_keep_teacher_and_advance_schedule(self):
        cfg = small_go()
        short = copy.deepcopy(cfg["sources"][0])
        short["gameConfigGenerator"]["rules"]["moveBounds"]["maxPlies"] = 1
        cfg["sources"].insert(0, short)
        cfg["training"].update(validation=0, minRows=1)
        cfg["search"].update(games=1, opening=1)
        run = self.train("empty", cfg)
        first = run / "i-000001"
        self.assertIsNone(load(first / "manifest.json")["candidate"])
        self.assertFalse((first / "candidate.onnx").exists())
        self.train("empty", None, "--iterations", 3)
        second, third = run / "i-000002", run / "i-000003"
        self.assertEqual(load(second / "collection.json")["teacherAge"], 1)
        self.assertEqual(load(third / "manifest.json")["candidate"], load(second / "manifest.json")["candidate"])
        self.assertEqual(load(third / "collection.json")["startIndex"], 2)
        self.assertEqual(load(third / "collection.json")["teacherIteration"], 2)
        self.assertEqual(load(third / "metrics.json")["training"]["totalSteps"], 1)
        self.assertFalse((third / "matches.json").exists())
        # The final iteration saves the latest trained model even when it
        # earned no update. Collection 3 used it without an archived export.
        self.assertFalse((second / "candidate.pt").exists())
        self.assertEqual((third / "candidate.pt").read_bytes(), (run / "trainer/model-000002.pt").read_bytes())
        inventory = json.loads(self.invoke("archive", run))
        self.assertEqual((inventory["games"], inventory["exports"]), (3, 1))
        (first / "metrics.json").unlink()
        self.invoke("archive", run, error="metrics.json")

    def test_live_game_crosses_a_model_change_at_a_ply_boundary(self):
        cfg = small_go()
        long, = cfg["sources"]
        long["gameConfigGenerator"]["rules"].update(forcedPassOnly=True, moveBounds={"maxPlies": 2})
        cfg["gameConfigMatcher"]["forcedPassOnly"]["values"] = [True]
        short = copy.deepcopy(long)
        short["gameConfigGenerator"]["rules"]["moveBounds"]["maxPlies"] = 1
        # Draw 0 trains the first network. Draw 2 finishes before draw 1,
        # which then finishes its last ply alongside draw 3 on the next model.
        cfg["sources"] = [short, long, short]
        cfg["search"]["games"] = 1
        cfg["training"].update(minRows=1, validation=0)
        run = self.train("handoff", cfg, "--games-per-worker", 2)
        second, third = run / "i-000002", run / "i-000003"
        # Fail publication after writing iteration 3's checkpoint, while
        # iteration 2 remains authoritative. Its model was never archived.
        blocker = third / "manifest.json"
        blocker.mkdir(parents=True)
        self.train("handoff", None, "--iterations", 3, "--games-per-worker", 2, error="boards-ai")
        blocker.rmdir()
        self.assertEqual(load(run / "latest.json"), {"iteration": 2})
        self.assertFalse((second / "candidate.pt").exists())
        self.assertTrue((run / "trainer/optimizer-000002.pt").exists())
        for work, tasks, carried, live in [(second, [2], 0, 1), (third, [1, 3], 1, 0)]:
            attempt, = load(work / "metrics.json")["collection"]["attempts"]
            stats = attempt["runtime"]
            self.assertEqual((attempt["indices"], stats["carriedIn"], stats["inProgress"]),
                             (tasks, carried, live))
            self.assertEqual((stats["plies"], stats["visits"], stats["samples"]), (2, [8], 2))
        self.assertEqual(load(second / "manifest.json")["nextTask"], 3)
        raw = run / "data/games/2.jsonl"
        game = load(raw)
        self.assertEqual((game["index"], game["plies"], game["visits"]), (1, 2, [8]))
        self.assertEqual(game["teachers"][0]["model"], "trainer/model-000002.pt")
        self.invoke("replay", "--input", raw, "--audit", run / "run.json")

        # A crash just before publication must preserve both completions,
        # including the one that started before this collection.
        self.train("handoff", None, "--iterations", 3)
        self.assertIn("Recovered 2 games   target=1   remaining=0", self.training_output)
        self.assertEqual(load(third / "manifest.json")["games"], 4)
        self.assertEqual(load(third / "manifest.json")["nextTask"], 4)
        self.assertEqual(load(raw), game)
        self.assertEqual({p.name for p in (run / "trainer").iterdir()},
                         {"state-000003.json", "model-000003.pt", "optimizer-000003.pt"})

    def test_repair_interrupted_out_of_order_collection(self):
        run = self.train("repair", small_go(), "--saves-every", 1)
        (self.base / "repair.json").unlink()
        manifest = load(run / "run.json")
        self.assertEqual(manifest["settings"]["training"]["savesEvery"], 1)
        self.assertTrue({"format", "versions", "device", "optimizer"}.isdisjoint(manifest))
        work = run / "i-000001"
        original = load(work / "dataset.json")["fresh"]
        self.assertEqual([r["id"] for r in original], list(range(4)))
        games = sorted((run / "data/games").glob("*.jsonl"), key=lambda p: load(p)["index"])
        # Recreate the state before the pointer was published. A partial line
        # after two complete records must never consume a task.
        save(run / "latest.json", {"iteration": 0})
        partial = work / "selfplay-00000.partial"
        partial.write_bytes(games[3].read_bytes() + games[1].read_bytes() + games[0].read_bytes()[:10])
        self.train("repair", None, "--iterations", 2, "--saves-every", 8, "--full-visits", 7,
                   "--games-per-iteration", 2, "--lr", 0.01, "--training-batch", 1, "--games-per-worker", 2)
        self.assertIn("Recovered 2 games   target=4   remaining=2", self.training_output)
        self.assertEqual(self.training_output.count("stones=["), 4)
        # The first collection keeps its original schedule, even across a change of options.
        restored = load(work / "dataset.json")["fresh"]
        self.assertEqual([r["id"] for r in restored], [r["id"] for r in original])
        self.assertEqual([load(run / "data/games" / f"{r['id']}.jsonl")["index"] for r in restored],
                         [3, 1, 0, 2])
        stats = load(work / "metrics.json")["collection"]
        self.assertEqual((stats["verifiedGames"], stats["gamesMissingTelemetry"]), (4, 2))
        self.assertEqual([a["indices"] for a in stats["attempts"]], [[1, 3], [0, 2]])
        self.assertFalse(partial.exists())
        self.assertFalse(list(work.glob("candidate.*")))
        self.assertIsNone(load(work / "manifest.json")["exported"])
        second = run / "i-000002"
        plan = load(second / "collection.json")
        self.assertEqual((plan["startIndex"], plan["games"], plan["plan"]["visits"]), (4, 2, 7))
        training = load(second / "metrics.json")["training"]
        self.assertEqual(load(work / "metrics.json")["training"]["learningRate"], 0.01)
        self.assertAlmostEqual(training["learningRate"], 0.01 * manifest["settings"]["training"]["decay"])
        self.assertEqual((training["totalSteps"], training["samples"]), (2, 1))
        self.assertEqual(load(run / "run.json"), manifest)
        self.assertEqual(load(run / "latest.json"), {"iteration": 2})
        self.train("repair", None, "--iterations", 3)
        third = load(run / "i-000003/collection.json")
        # One unfinished game was in RAM when the process exited. Retire its draw ID.
        self.assertEqual((third["startIndex"], third["games"]), (7, 4))
        self.assertEqual(load(run / "data/games/6.jsonl")["index"], 7)
        self.assertEqual(json.loads(self.invoke("archive", run))["games"], 10)

    def test_deferred_move_survives_restart_and_eviction(self):
        cfg = small_go()
        cfg["seed"] = 5  # After the first fit, draw the two-prefix move, then the one-prefix move.
        rules = cfg["sources"][0]["gameConfigGenerator"]["rules"]
        rules.update(forcedPassOnly=True, moveBounds={"maxPlies": 2})
        rules["turns"][0]["stones"] = [1, 2]
        matcher = cfg["gameConfigMatcher"]
        matcher["forcedPassOnly"]["values"] = [True]
        matcher["turns"][0]["values"] = [rules["turns"][0]]
        cfg["search"]["games"] = 1
        cfg["training"].update(validation=0, minRows=2, expandWindowPerRow=0,
                               samplesPerFresh=0.5, sampleBy="game", averageDecay=0)
        run = self.train("deferred", cfg, "--iterations", 2)
        second, third = run / "i-000002", run / "i-000003"
        dataset = load(second / "dataset.json")
        # The cutoff bisects a two-prefix decision. Both prefixes must remain available.
        self.assertEqual((dataset["windowRows"], dataset["games"][0]["retained"]["rows"]), (2, 3))
        self.assertEqual(load(second / "manifest.json")["candidate"], 1)
        self.assertEqual(load(second / "metrics.json")["training"]["deferredRows"], 2)
        # Only trajectories persist. The deferred move must remain usable
        # even after the next collection pushes its game out of the window.
        self.assertEqual({p.name for p in (run / "data").iterdir()}, {"games"})
        self.train("deferred", None, "--iterations", 3)
        self.assertEqual([g["id"] for g in load(third / "dataset.json")["games"]], [2])
        self.assertEqual({p.name for p in (run / "data").iterdir()}, {"games"})
        metrics = load(third / "metrics.json")["training"]
        self.assertEqual((metrics["steps"], metrics["samples"], metrics["effectiveWeight"]), (1, 3, 2))
        heads = metrics["headSums"]
        value = sum(heads[h] for h in ("value", "valueLong", "valueMedium", "valueShort")) / 4
        self.assertAlmostEqual(heads["valueLoss"], value, places=5)
        weighted = heads["policy"] + value + cfg["training"]["ownership"] * heads["ownership"]
        self.assertAlmostEqual(weighted / metrics["effectiveWeight"], metrics["loss"], places=5)
        self.assertEqual(metrics["batches"], [dict(decisions=2, rows=3, count=1)])
        self.assertEqual(metrics["uniqueDecisions"], 2)
        import onnx
        metadata = onnx.load(third / "candidate.onnx").metadata_props
        model = json.loads(next(p.value for p in metadata if p.key == "boards"))
        self.assertEqual(model["gameConfigMatcher"], load(run / "run.json")["spec"]["gameConfigMatcher"])
        provenance = json.loads(next(p.value for p in metadata if p.key == "boards.training"))
        self.assertEqual(provenance["drawsThisRun"], 4)

    def test_game_split_and_zero_weight_ownership_transfer(self):
        import torch
        cfg = small_go()

        def rectangle(width):
            generator = copy.deepcopy(cfg["sources"][0]["gameConfigGenerator"])
            generator["board"]["source"] = f"rectB({width}, 4);"
            return generator

        cfg["gameConfigMatcher"]["cleg"] = [rectangle(n)["board"]["source"] for n in (4, 5, 6)]
        cfg["sources"] = [dict(gameConfigGenerator=rectangle(n)) for n in (4, 5)]
        cfg["training"].update(minRows=9, sampleBy="decision")
        first = self.train("coverage", cfg) / "i-000001"
        dataset = load(first / "dataset.json")
        self.assertEqual(dataset["totals"], dict(training=9, uniform=9, validation=3))
        coverage = dataset["coverage"]
        self.assertEqual(len(load(first.parent / "run.json")["spec"]["gameConfigMatcher"]["cleg"]), 3)
        # Both board sizes have two games. Only one game goes to validation.
        self.assertCountEqual([(s["train"], s["valid"]) for s in coverage["sources"]], [(2, 0), (1, 1)])
        report = load(first / "metrics.json")
        self.assertEqual(report["training"]["sampleLimit"], 9)
        valid = report["validation"]
        self.assertEqual(valid["overall"]["rows"], 1)
        self.assertGreater(valid["overall"]["uniformPolicy"], 0)
        phases = [v for k, v in valid.items() if k.startswith("phase.")]
        self.assertEqual(sum(s["rows"] for s in phases), valid["overall"]["rows"])
        self.assertTrue(all("valueShort" in s and "valueShortFinal" in s for s in phases))
        cfg["training"]["ownership"] = 0
        cfg["network"]["auxiliary"] = False
        self.train("changed-head", cfg, "--warm-start", first / "candidate.pt", error="network.auxiliary")
        cfg["network"]["auxiliary"] = True
        detached = self.base / "weights.pt"
        detached.write_bytes((first / "candidate.pt").read_bytes())
        child = self.train("zero", cfg, "--warm-start", detached)
        self.assertEqual(load(child / "i-000001/collection.json")["teacher"]["model"], "initial.pt")

        def head(path):
            weights = torch.load(path, weights_only=True)["weights"]
            return {name: w for name, w in weights.items() if name.startswith("ownership.")}

        original = head(first / "candidate.pt")
        self.assertTrue(original)
        torch.testing.assert_close(head(child / "i-000001/candidate.pt"), original, rtol=0, atol=0)
        checkpoint = torch.load(child / "trainer/optimizer-000001.pt", weights_only=True)
        live = {k: v for k, v in checkpoint["live"].items() if k.startswith("ownership.")}
        torch.testing.assert_close(live, original, rtol=0, atol=0)
        self.assertEqual(set(checkpoint), {"live", "optimizer", "averagedSteps"})

    def test_offline_union_preserves_explicit_partitions_and_source_indices(self):
        cfg = small_go()
        source, = cfg["sources"]
        cfg["sources"] = [dict(source, weight=2), source]
        cfg["search"]["games"] = 6
        cfg["training"]["minRows"] = 5
        parent = self.train("producer", cfg)
        work = parent / "i-000001"
        saved = load(work / "dataset.json")
        raw = list((parent / "data/games").glob("*.jsonl"))
        restricted = copy.deepcopy(cfg)
        restricted["gameConfigMatcher"]["maxPlies"] = {"kind": "oneOf", "values": [7]}
        for item in restricted["sources"]:
            item["gameConfigGenerator"]["rules"]["moveBounds"]["maxPlies"] = 7
        self.train("outside-import", restricted, "--retrain", raw[0], error="does not match this go setup")
        # Only the producer's source indices have meaning for imported games.
        cfg["sources"] = [source]
        cfg["seed"] += 1
        inputs = [*raw, work / "dataset.json", raw[0]]
        child = self.train("warm", cfg, "--warm-start", work / "candidate.pt", "--retrain", *inputs)
        window = load(child / "i-000001/dataset.json")
        games, coverage = window["games"], window["coverage"]
        self.assertEqual(len(games), 6)
        partitions = {tuple(g["key"]): g["partition"] for g in games}
        for g in saved["games"]:
            self.assertEqual(partitions[tuple(g["key"])], g["partition"])
        self.assertEqual([(s["source"], s["fresh"]) for s in coverage["sources"]], [(0, 4), (1, 2)])
        self.assertEqual([g["source"] for g in games], [0, 0, 1] * 2)
        conflict = copy.deepcopy(saved)
        first = conflict["games"][0]
        first["partition"] = "valid" if first["partition"] == "train" else "train"
        save(work / "conflict.json", conflict)
        self.train("split-conflict", cfg, "--retrain", work / "dataset.json", work / "conflict.json",
                   error="Conflicting partitions")
        cfg["encoderOptions"]["pastOccu"] = 4
        self.train("incompatible", cfg, "--warm-start", work / "candidate.pt", error="encoderOptions.pastOccu")
        cfg["network"] = dict(kind="residual-cnn-v2", width=8, layers=1)
        cfg["grid"] = dict(sideLens=[4, 4])
        cnn = self.train("cnn", cfg, "--retrain", work / "dataset.json", work / "dataset.json")
        converted = load(cnn / "i-000001/dataset.json")["games"]
        replay = json.loads(self.invoke("replay", "--input", raw[0], "--features", "--learner", cnn / "run.json"))
        for field in ("grid", "encoderOptions", "layout"):
            self.assertEqual(replay["contract"][field], load(cnn / "run.json")["spec"][field])
        self.assertCountEqual([g["key"] for g in converted], [g["key"] for g in saved["games"]])
        def retained(items):
            return {tuple(g["key"]): g["retained"] for g in items}

        self.assertEqual(retained(converted), retained(saved["games"]))
        for game in converted:
            original = parent / "data/games" / f"{game['key'][2]}.jsonl"
            self.assertEqual(load(cnn / "data/games" / f"{game['id']}.jsonl"), load(original))
        bad = self.base / "conflict.jsonl"
        save(bad, dict(load(raw[0]), seed=11))
        self.train("conflict", cfg, "--retrain", raw[0], bad, error="Different records")
        save(bad, dict(load(raw[1]), rulesVersion="invalid"))
        rejected = self.train("rejected", cfg, "--retrain", raw[0], raw[0], bad, error="conflict.jsonl")
        diagnostic = load(rejected / "i-000001/rejected.json")
        self.assertEqual((diagnostic["path"], diagnostic["accepted"]), (str(bad), 1))
        self.assertEqual(load(rejected / "latest.json")["iteration"], 0)

    def test_distinct_games_from_one_saved_position_split_independently(self):
        cfg = small_go()
        run = self.train("original", cfg)
        game = load(run / "i-000001/dataset.json")["games"][0]
        saved = self.base / "saved.json"
        raw = run / "data/games" / f"{game['id']}.jsonl"
        deeper = json.loads(self.invoke("replay", "--input", raw, "--features", "--past-occu", 4))
        self.assertEqual(deeper["contract"]["encoderOptions"], {"nBound": 81, "pastOccu": 4})
        self.assertEqual(deeper["values"], load(raw)["values"])
        self.invoke("replay", "--input", raw, "--extract", game["key"][2], saved)
        tree = dict(load(saved), head=0)
        shorter = copy.deepcopy(tree)
        shorter["tree"]["nodes"].pop()
        cfg["sources"] = [dict(savedGame=r) for r in (shorter, tree)]
        branch = self.train("branch", cfg)
        games = load(branch / "i-000001/dataset.json")["games"]
        self.assertEqual({g["source"] for g in games}, {0, 1})
        self.assertEqual({g["partition"] for g in games}, {"train", "valid"})

    def test_opening_only_pairs_cannot_pass_and_sampler_decisions_count(self):
        cfg = small_go()
        source, = cfg["sources"]
        cfg["sources"] = [dict(source, weight=2), source]
        cfg["evaluation"] = dict(pairs=2, visits=3, opening=4, opponents={"random-no-eye-fill": 0}, incumbent=0)
        run = self.train("short", cfg)
        self.assertEqual({p.name for p in run.glob("*.json")}, {"run.json", "latest.json"})
        work = run / "i-000001"
        manifest = load(work / "manifest.json")
        self.assertIsNone(manifest["incumbent"])
        self.assertIs(manifest["promoted"], False)
        result, = load(work / "matches.json")
        self.assertIsNone(result["adjustedScore"])
        score = result["scores"]["overall"]
        self.assertEqual((score["pairs"], score["automaticGames"], score["score"]), (0, 4, None))
        # Standalone play and audits read the appropriate source weights from the saved run.
        settings = run / "run.json"
        play = self.base / "play.jsonl"
        self.invoke("selfplay", "--config", settings, "--output", play, "--games", 3, "--visits", 3,
                    "--games-per-worker", 2)
        records = sorted(map(json.loads, play.read_bytes().splitlines()), key=lambda r: r["index"])
        self.assertEqual([r["origin"]["source"] for r in records], [0, 0, 1])
        paired = (work / result["path"]).read_bytes()
        matches = sorted(map(json.loads, paired.splitlines()), key=lambda r: r["index"])
        self.assertEqual([r["origin"]["source"] for r in matches], [0, 0, 1, 1])
        # A single audit switches schedules by task type, even out of order.
        mixed = self.base / "mixed.jsonl"
        mixed.write_bytes(b"\n".join(reversed((play.read_bytes() + paired).splitlines())) + b"\n")
        self.invoke("replay", "--input", mixed, "--audit", settings)
        path = self.base / "one.jsonl"
        self.invoke("match", "--output", path, "--config", settings, "--model", work / "candidate.onnx",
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
        ref = self.train("reference", cfg) / "initial.pt"
        cfg["search"]["teacherPolicy"] = "promoted"
        cfg["evaluation"] = dict(pairs=1, visits=2, opening=0, opponents={str(ref): 0}, incumbent=0)
        run = self.train("against", cfg, "--iterations", 2)
        # An unarchived promotion is both the next teacher and an ONNX opponent.
        self.assertFalse(list((run / "i-000001").glob("candidate.*")))
        self.assertIs(load(run / "i-000001/manifest.json")["promoted"], True)
        self.assertEqual(load(run / "i-000002/collection.json")["teacherIteration"], 1)
        self.assertEqual(load(run / "i-000002/matches.json")[1]["opponent"], "incumbent")
        self.assertFalse((run / "trainer/model-000001.onnx").exists())
        ref.write_bytes((run / "i-000002/candidate.pt").read_bytes())
        self.train("against", None, "--iterations", 3)
        self.assertEqual(load(run / "i-000003/matches.json")[0]["opponent"], str(ref))
        self.assertEqual(json.loads(self.invoke("archive", run))["exports"], 2)
