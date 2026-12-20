"""Collection, recovery, offline replay and paired evaluation through boards-ai."""

import copy
import hashlib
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
        self.assertEqual(json.loads(self.invoke("archive", run))["games"], 3)
        save(first / "metrics.json", {})
        self.invoke("archive", run, error="iteration 1")

    def test_repair_interrupted_out_of_order_collection(self):
        run = self.train("repair", small_go())
        work = run / "i-000001"
        original = load(work / "dataset.json")["fresh"]
        games = sorted((run / "data/games").glob("*.jsonl"), key=lambda p: load(p)["index"])
        # Recreate the state before the pointer was published. A partial line
        # after two complete records must never consume a task.
        save(run / "latest.json", dict(load(run / "latest.json"), iteration=0, manifest=None))
        partial = work / "selfplay-00000.partial"
        partial.write_bytes(games[3].read_bytes() + games[1].read_bytes() + games[0].read_bytes()[:10])
        self.train("repair")
        # Recovered and newly generated games must reproduce both digests in task order.
        self.assertEqual(load(work / "dataset.json")["fresh"], original)
        stats = load(work / "metrics.json")["collection"]
        self.assertEqual((stats["verifiedGames"], stats["gamesMissingTelemetry"]), (4, 2))
        self.assertEqual([a["indices"] for a in stats["attempts"]], [[1, 3], [0, 2]])
        self.assertFalse(partial.exists())
        self.invoke("archive", run)

    def test_deferred_move_survives_restart_and_eviction(self):
        cfg = small_go()
        cfg["seed"] = 7  # Draw the two-prefix move first, then the one-prefix move.
        rules = cfg["sources"][0]["recipe"]["rules"]
        rules.update(forcedPassOnly=True, maxPlies=2)
        rules["turns"][0]["stones"] = [1, 2]
        matcher = cfg["gameConfigMatcher"]
        matcher["forcedPassOnly"]["values"] = [True]
        matcher["turns"][0]["values"] = [rules["turns"][0]]
        cfg["search"]["games"] = 1
        cfg["training"].update(validation=0, windowGames=1, samplesPerFresh=0.5)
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
        trace = hashlib.sha256()
        for i, folder in enumerate((first, second)):
            raw = load(folder / "dataset.json")["games"][0]["raw"]
            trace.update(json.dumps([raw, i], separators=(",", ":")).encode())
        self.assertEqual(metrics["trace"], trace.hexdigest())
        self.assertEqual(metrics["initialCalibration"]["before"]["16"]["games"], 1)
        import onnx
        metadata = onnx.load(second / "candidate.onnx").metadata_props
        model = json.loads(next(p.value for p in metadata if p.key == "boards"))
        self.assertEqual(model["gameConfigMatcher"], load(run / "run.json")["spec"]["gameConfigMatcher"])
        provenance = json.loads(next(p.value for p in metadata if p.key == "boards.training"))
        self.assertEqual(provenance["drawsThisRun"][0]["decisions"], 2)

    def test_held_out_family_and_zero_weight_ownership_transfer(self):
        import torch
        cfg = small_go()

        def rectangle(width):
            recipe = copy.deepcopy(cfg["sources"][0]["recipe"])
            recipe["board"]["source"] = f"rectB({width}, 4);"
            return recipe

        cfg["gameConfigMatcher"]["cleg"] = [rectangle(n)["board"]["source"] for n in (4, 5, 6)]
        cfg["sources"] = [dict(family=str(n), recipe=rectangle(n)) for n in (4, 5)]
        cfg["training"].update(splitBy="topology", familyWeights={"4": 2, "5": 5}, sampleBy="decision")
        first = self.train("coverage", cfg) / "i-000001"
        coverage = load(first / "dataset.json")["coverage"]
        self.assertEqual(len(load(first.parent / "run.json")["spec"]["gameConfigMatcher"]["cleg"]), 3)
        self.assertCountEqual([s["status"] for s in coverage["sources"]], ["trainable", "held-out"])
        report = load(first / "metrics.json")
        valid = report["validation"]
        self.assertGreater(valid["overall"]["uniformPolicy"], 0)
        phases = [v for k, v in valid.items() if k.startswith("phase.")]
        self.assertEqual(sum(s["rows"] for s in phases), valid["overall"]["rows"])
        self.assertTrue(all("valueShort" in s and "valueShortFinal" in s for s in phases))
        label, = report["training"]["decisions"]
        self.assertEqual(coverage["families"][label]["probability"], 1)
        cfg["training"]["ownership"] = 0
        cfg["network"]["auxiliary"] = False
        self.train("changed-head", cfg, "--warm-start", first / "candidate.pt", error="network.auxiliary")
        cfg["network"]["auxiliary"] = True
        child = self.train("zero", cfg, "--warm-start", first / "candidate.pt")
        self.assertEqual(load(child / "i-000001/collection.json")["teacher"]["model"],
                         load(child / "run.json")["initialWeights"])

        def head(path):
            weights = torch.load(path, weights_only=True)["weights"]
            return {name: w for name, w in weights.items() if name.startswith("ownership.")}

        original = head(first / "candidate.pt")
        self.assertTrue(original)
        for artifact in ("state.pt", "candidate.pt"):
            torch.testing.assert_close(head(child / "i-000001" / artifact), original, rtol=0, atol=0)

    def test_family_weights_and_parent_split_survive_offline_union(self):
        cfg = small_go()
        source, = cfg["sources"]
        cfg["sources"] = [dict(source, family=f) for f in ("rare", "common")]
        cfg["search"].update(games=6)
        cfg["training"].update(windowGames=2, familyWeights={"rare": 3})
        parent = self.train("producer", cfg)
        work = parent / "i-000001"
        saved = load(work / "dataset.json")
        self.assertEqual(saved["summary"]["starts"], 1)
        self.assertGreater(saved["summary"]["setupDigests"], 1)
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
        history = load(next((parent / "data/splits").glob("*.json")))["groups"]
        games, coverage = window["games"], window["coverage"]
        self.assertEqual(len(games), 6)
        self.assertEqual([g["partition"] for g in games], [history[g["lineage"]] for g in games])
        self.assertEqual(coverage["families"]["rare"]["probability"], 0.75)
        self.assertEqual(coverage["families"]["absent"]["probability"], 0)
        self.assertEqual([s["family"] for s in coverage["sources"] if s["status"] == "missing"], ["absent"])
        self.assertEqual([g["family"] for g in games], ["rare", "common"] * 3)
        conflict = copy.deepcopy(saved)
        first = conflict["games"][0]
        first["partition"] = "valid" if first["partition"] == "train" else "train"
        save(work / "conflict.json", conflict)
        self.train("split-conflict", cfg, "--warm-start", work / "candidate.pt", "--retrain",
                   work / "conflict.json", error="Conflicting dataset partitions")
        cfg["encoderOptions"]["pastOccu"] = 4
        self.train("incompatible", cfg, "--warm-start", work / "candidate.pt", error="encoderOptions.pastOccu")
        cfg["network"] = dict(kind="residual-cnn-v1", width=8, layers=1)
        cfg["grid"] = dict(sideLens=[4, 4])
        cnn = self.train("cnn", cfg, "--retrain", work / "dataset.json", work / "dataset.json")
        converted = load(cnn / "i-000001/dataset.json")["games"]
        replay = json.loads(self.invoke("replay", "--input", raw[0], "--features", "--learner", cnn / "run.json"))
        for field in ("grid", "encoderOptions", "layout"):
            self.assertEqual(replay["contract"][field], load(cnn / "run.json")["spec"][field])
        self.assertEqual({g["trajectory"] for g in converted}, {g["trajectory"] for g in saved["games"]})
        self.assertTrue({g["features"] for g in converted}.isdisjoint(g["features"] for g in saved["games"]))
        bad = self.base / "conflict.jsonl"
        save(bad, dict(load(raw[0]), seed=11))
        self.train("conflict", cfg, "--retrain", raw[0], bad, error="Different records")
        save(bad, dict(load(raw[1]), setupDigest="damaged"))
        rejected = self.train("rejected", cfg, "--retrain", raw[0], raw[0], bad, error="conflict.jsonl")
        diagnostic = load(rejected / "i-000001/rejected.json")
        self.assertEqual((diagnostic["path"], diagnostic["accepted"]), (str(bad), 1))
        self.assertEqual(load(rejected / "latest.json")["iteration"], 0)

    def test_extracted_lineage_survives_an_unplayed_branch(self):
        cfg = small_go()
        run = self.train("original", cfg)
        game = load(run / "i-000001/dataset.json")["games"][0]
        saved = self.base / "saved.json"
        raw = run / "data/games" / (game["raw"] + ".jsonl")
        deeper = json.loads(self.invoke("replay", "--input", raw, "--features", "--past-occu", 4))
        self.assertEqual(deeper["contract"]["encoderOptions"], {"nBound": 81, "pastOccu": 4})
        self.assertEqual(deeper["trajectory"], game["trajectory"])
        self.invoke("replay", "--input", raw, "--extract", game["key"][2], saved)
        tree = dict(load(saved), head=0)
        shorter = copy.deepcopy(tree)
        shorter["tree"]["nodes"].pop()
        cfg["sources"] = [dict(recipe=r, family="related") for r in (shorter, tree)]
        branch = self.train("branch", cfg)
        games = load(branch / "i-000001/dataset.json")["games"]
        self.assertEqual(len({g["recipe"] for g in games}), 2)
        self.assertEqual({g["group"] for g in games}, {game["group"]})
        self.assertEqual({g["partition"] for g in games}, {"train"})

    def test_opening_only_pairs_cannot_pass_and_sampler_decisions_count(self):
        cfg = small_go()
        cfg["evaluation"] = dict(pairs=2, visits=3, opening=4, opponents={"random-no-eye-fill": 0}, incumbent=0)
        run = self.train("short", cfg)
        work = run / "i-000001"
        self.assertIsNone(load(work / "manifest.json")["incumbent"])
        result, = load(work / "matches.json")
        self.assertIsNone(result["adjustedScore"])
        score = result["scores"]["overall"]
        self.assertEqual((score["pairs"], score["automaticGames"], score["score"]), (0, 4, None))
        path = self.base / "one.jsonl"
        self.invoke("match", "--output", path, "--config", run / "evaluation.json", "--model", work / "candidate.onnx",
                    "--against", "random-no-eye-fill", "--opening", 2, "--visits", 3, "--games", 2)
        scored = json.loads(self.invoke("evaluate", path))["overall"]
        self.assertEqual((scored["pairs"], scored["decisions"]), (1, [1, 1]))
        self.assertIsNone(scored["fixedMixSE"])
        # Within-source scores can be constant even with large differences between sources.
        games = [json.loads(line) for line in path.read_bytes().splitlines()]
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
        self.invoke("archive", run, error="match records")

    def test_reference_identity_is_pinned(self):
        cfg = small_go()
        ref = self.train("reference", cfg) / "initial.pt"
        cfg["evaluation"] = dict(pairs=1, visits=2, opponents={str(ref): 0.5}, incumbent=0.5)
        run = self.train("against", cfg)
        self.assertEqual(load(run / "run.json")["opponentBindings"][str(ref)], hashlib.sha256(ref.read_bytes()).hexdigest())
        ref.write_bytes(b"changed")
        self.train("against", error="opponentBindings")
