"""Collection, recovery, offline replay and paired evaluation through boards-ai."""

import copy
import json

from test_support import RunnerCase, load, save, small_go


class Runs(RunnerCase):
    def test_training_requires_an_explicit_match_for_every_source(self):
        cfg = small_go()
        matcher = cfg.pop("gameConfigMatcher")
        self.train("missing", cfg, error="gameConfigMatcher")
        cfg["gameConfigMatcher"] = matcher
        second = copy.deepcopy(cfg["sources"][0])
        second["recipe"]["rules"]["komi"] = [0, 3.5]
        cfg["sources"].append(second)
        self.train("outside", cfg, error="Source 1: The declared source is outside gameConfigMatcher")

    def test_empty_collections_keep_teacher_and_advance_schedule(self):
        cfg = small_go()
        short = copy.deepcopy(cfg["sources"][0])
        short["recipe"]["rules"]["maxPlies"] = 1
        cfg["sources"].insert(0, short)
        cfg["training"].update(validation=0)
        cfg["search"].update(initialGames=1, games=1, opening=1)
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
        self.assertEqual(json.loads(self.invoke("archive", run))["games"], 3)
        (first / "metrics.json").unlink()
        self.invoke("archive", run, error="metrics.json")

    def test_repair_interrupted_out_of_order_collection(self):
        run = self.train("repair", small_go())
        (self.base / "repair.json").unlink()
        manifest = load(run / "run.json")
        self.assertTrue({"versions", "device", "optimizer"}.isdisjoint(manifest))
        work = run / "i-000001"
        original = load(work / "dataset.json")["fresh"]
        self.assertEqual([r["id"] for r in original], list(range(4)))
        games = sorted((run / "data/games").glob("*.jsonl"), key=lambda p: load(p)["index"])
        # Recreate the state before the pointer was published. A partial line
        # after two complete records must never consume a task.
        save(run / "latest.json", {"iteration": 0})
        partial = work / "selfplay-00000.partial"
        partial.write_bytes(games[3].read_bytes() + games[1].read_bytes() + games[0].read_bytes()[:10])
        self.train("repair", None, "--iterations", 2, "--full-visits", 7, "--games-per-iteration", 2,
                   "--lr", 0.01, "--training-batch", 1)
        # The first collection keeps its original schedule, even across a change of options.
        self.assertEqual(load(work / "dataset.json")["fresh"], original)
        stats = load(work / "metrics.json")["collection"]
        self.assertEqual((stats["verifiedGames"], stats["gamesMissingTelemetry"]), (4, 2))
        self.assertEqual([a["indices"] for a in stats["attempts"]], [[1, 3], [0, 2]])
        self.assertFalse(partial.exists())
        second = run / "i-000002"
        plan = load(second / "collection.json")
        self.assertEqual((plan["startIndex"], plan["games"], plan["plan"]["visits"]), (4, 2, 7))
        training = load(second / "metrics.json")["training"]
        self.assertEqual((training["learningRate"], training["totalSteps"], training["samples"]), (0.01, 2, 1))
        self.assertEqual(load(run / "run.json"), manifest)
        self.assertEqual(load(run / "latest.json"), {"iteration": 2})
        self.train("repair", None, "--iterations", 3)
        third = load(run / "i-000003/collection.json")
        self.assertEqual((third["startIndex"], third["games"]), (6, 4))
        self.assertEqual(json.loads(self.invoke("archive", run))["games"], 10)

    def test_deferred_move_survives_restart_and_eviction(self):
        cfg = small_go()
        cfg["seed"] = 7  # Draw the two-prefix move first, then the one-prefix move.
        rules = cfg["sources"][0]["recipe"]["rules"]
        rules.update(forcedPassOnly=True, maxPlies=2)
        rules["turns"][0]["stones"] = [1, 2]
        matcher = cfg["gameConfigMatcher"]
        matcher["forcedPassOnly"]["values"] = [True]
        matcher["turns"][0]["values"] = [rules["turns"][0]]
        cfg["search"].update(initialGames=1, games=1)
        cfg["training"].update(validation=0, windowGames=1, samplesPerFresh=0.5, sampleBy="game")
        run = self.train("deferred", cfg)
        first, second = run / "i-000001", run / "i-000002"
        self.assertIsNone(load(first / "manifest.json")["candidate"])
        self.assertEqual(load(first / "metrics.json")["training"]["deferredRows"], 2)
        # Resuming must be able to regenerate the evicted game's features.
        cache = next((run / "data/features").glob("*.msgpack"))
        cache.unlink()
        self.train("deferred", None, "--iterations", 2)
        self.assertTrue(cache.exists())
        metrics = load(second / "metrics.json")["training"]
        self.assertEqual((metrics["steps"], metrics["samples"], metrics["effectiveWeight"]), (1, 3, 2))
        heads = metrics["headSums"]
        value = sum(heads[h] for h in ("value", "valueLong", "valueMedium", "valueShort")) / 4
        self.assertAlmostEqual(heads["valueLoss"], value, places=5)
        weighted = heads["policy"] + value + cfg["training"]["ownership"] * heads["ownership"]
        self.assertAlmostEqual(weighted / metrics["effectiveWeight"], metrics["loss"], places=5)
        self.assertEqual(metrics["batches"], [dict(decisions=2, rows=3, count=1)])
        self.assertEqual(metrics["uniqueDecisions"], 2)
        import onnx
        metadata = onnx.load(second / "candidate.onnx").metadata_props
        model = json.loads(next(p.value for p in metadata if p.key == "boards"))
        self.assertEqual(model["gameConfigMatcher"], load(run / "run.json")["spec"]["gameConfigMatcher"])
        provenance = json.loads(next(p.value for p in metadata if p.key == "boards.training"))
        self.assertEqual(provenance["drawsThisRun"], {"source:0": 2})

    def test_game_split_and_zero_weight_ownership_transfer(self):
        import torch
        cfg = small_go()

        def rectangle(width):
            recipe = copy.deepcopy(cfg["sources"][0]["recipe"])
            recipe["board"]["source"] = f"rectB({width}, 4);"
            return recipe

        cfg["gameConfigMatcher"]["cleg"] = [rectangle(n)["board"]["source"] for n in (4, 5, 6)]
        cfg["sources"] = [dict(family=str(n), recipe=rectangle(n)) for n in (4, 5)]
        cfg["training"].update(familyWeights={"4": 2, "5": 5}, sampleBy="decision")
        first = self.train("coverage", cfg) / "i-000001"
        coverage = load(first / "dataset.json")["coverage"]
        self.assertEqual(len(load(first.parent / "run.json")["spec"]["gameConfigMatcher"]["cleg"]), 3)
        # Both board sizes have two games. Only one game goes to validation.
        self.assertCountEqual([(s["train"], s["valid"]) for s in coverage["sources"]], [(2, 0), (1, 1)])
        report = load(first / "metrics.json")
        valid = report["validation"]
        self.assertGreater(valid["overall"]["uniformPolicy"], 0)
        phases = [v for k, v in valid.items() if k.startswith("phase.")]
        self.assertEqual(sum(s["rows"] for s in phases), valid["overall"]["rows"])
        self.assertTrue(all("valueShort" in s and "valueShortFinal" in s for s in phases))
        self.assertAlmostEqual(coverage["families"]["4"]["probability"], 2 / 7)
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
        for artifact in ("state.pt", "candidate.pt"):
            torch.testing.assert_close(head(child / "i-000001" / artifact), original, rtol=0, atol=0)
        checkpoint = torch.load(child / "i-000001/state.pt", weights_only=True)
        self.assertEqual(set(checkpoint), {"weights", "optimizer", "average"})

    def test_offline_union_preserves_explicit_partitions_and_family_weights(self):
        cfg = small_go()
        source, = cfg["sources"]
        cfg["sources"] = [dict(source, family=f) for f in ("rare", "common")]
        cfg["search"]["initialGames"] = 6
        cfg["training"].update(windowGames=2, familyWeights={"rare": 3})
        parent = self.train("producer", cfg)
        work = parent / "i-000001"
        saved = load(work / "dataset.json")
        raw = list((parent / "data/games").glob("*.jsonl"))
        restricted = copy.deepcopy(cfg)
        restricted["gameConfigMatcher"]["maxPlies"] = {"kind": "oneOf", "values": [7]}
        for item in restricted["sources"]:
            item["recipe"]["rules"]["maxPlies"] = 7
        self.train("outside-import", restricted, "--retrain", raw[0], error="does not match this go setup")
        cfg["sources"].reverse()
        cfg["sources"].append(dict(source, family="absent"))
        cfg["training"]["familyWeights"]["absent"] = 9
        cfg["seed"] += 1
        inputs = [*raw, work / "dataset.json", raw[0]]
        child = self.train("warm", cfg, "--warm-start", work / "candidate.pt", "--retrain", *inputs)
        window = load(child / "i-000001/dataset.json")
        games, coverage = window["games"], window["coverage"]
        self.assertEqual(len(games), 6)
        partitions = {tuple(g["key"]): g["partition"] for g in games}
        for g in saved["games"]:
            self.assertEqual(partitions[tuple(g["key"])], g["partition"])
        self.assertEqual(coverage["families"]["rare"]["probability"], 0.75)
        self.assertEqual(coverage["families"]["absent"]["probability"], 0)
        self.assertEqual([s["family"] for s in coverage["sources"] if s["status"] == "missing"], ["absent"])
        self.assertEqual([g["family"] for g in games], ["rare", "common"] * 3)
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
        cfg["sources"] = [dict(recipe=r, family="branch") for r in (shorter, tree)]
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
        self.assertIsNone(load(work / "manifest.json")["incumbent"])
        result, = load(work / "matches.json")
        self.assertIsNone(result["adjustedScore"])
        score = result["scores"]["overall"]
        self.assertEqual((score["pairs"], score["automaticGames"], score["score"]), (0, 4, None))
        # Standalone play and audits read the appropriate source weights from the saved run.
        settings = run / "run.json"
        play = self.base / "play.jsonl"
        self.invoke("selfplay", "--config", settings, "--output", play, "--games", 3, "--visits", 3)
        records = sorted(map(json.loads, play.read_bytes().splitlines()), key=lambda r: r["index"])
        self.assertEqual([r["origin"]["source"] for r in records], [0, 0, 1])
        self.invoke("replay", "--input", play, "--audit", settings)
        self.invoke("replay", "--input", work / result["path"], "--audit", settings)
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
        cfg["evaluation"] = dict(pairs=1, visits=2, opponents={str(ref): 0.5}, incumbent=0.5)
        run = self.train("against", cfg)
        ref.write_bytes((run / "i-000001/candidate.pt").read_bytes())
        self.train("against", None, "--iterations", 2)
        self.assertEqual(load(run / "i-000002/matches.json")[0]["opponent"], str(ref))
