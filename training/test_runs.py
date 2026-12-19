"""Small end-to-end checks for collection, evaluation and resumed runs."""

import copy
import json
import subprocess
import tempfile
import unittest
from pathlib import Path

from runtime import ROOT, configure, inside

configure()

from artifacts import digest, encoded, file_digest, load_torch, save_json, save_torch
from archive import audit
from collection import collect
from dataset import Dataset
from evaluate import report
from native import Runtime, Schedule, default_runner
from retrain import restore_import
from run_state import initialize, resume
from settings import load
from train import load_trainer, train_iteration


def small_go():
    cfg = load(ROOT / "training/go-run.json")
    recipe = load(ROOT / "training/go.json")
    recipe["board"]["source"] = "rectB(4, 4);"
    recipe["rules"]["maxPlies"] = 3
    cfg.update(sources=[{"recipe": recipe}], evaluation=None)
    cfg["network"].update(width=8, layers=1)
    cfg["search"].update(games=4, visits=4, cheapProbability=0, cheapVisits=1)
    cfg["training"].update(steps=1, batch=2)
    return cfg


class Runs(unittest.TestCase):
    def setUp(self):
        self.runtime = Runtime(default_runner(), 1, 2, 4, "cpu")
        self.base = Path(self.enterContext(tempfile.TemporaryDirectory(dir=inside(ROOT / "checkpoints"))))

    def start(self, name, config, warm=None, retrain=()):
        path = self.base / f"{name}.json"
        save_json(path, config)
        return initialize(self.base / name, self.runtime, path, warm, retrain)

    def advance(self, run):
        progress = run.latest()
        trainer = load_trainer(run, progress, "cpu")
        return train_iteration(self.runtime, run, trainer, progress)

    def window(self, run):
        work = run.store.iteration(1)
        games, _ = collect(run.store, work, self.runtime, run.collection(run.latest()))
        return run.freeze(work, games, run.latest())

    def test_empty_collections_keep_teacher_and_advance_schedule(self):
        cfg = small_go()
        short = copy.deepcopy(cfg["sources"][0])
        short["recipe"]["rules"]["maxPlies"] = 1
        cfg["sources"].insert(0, short)
        cfg["training"].update(validation=0)
        cfg["search"].update(games=1, opening=1)
        run = self.start("empty", cfg)
        first = self.advance(run)
        self.assertIsNone(first.candidate)
        self.assertFalse(run.store.iteration(1).export.exists())
        resumed = resume(run.store.root, self.runtime, None)
        second = self.advance(resumed)
        self.assertEqual(second.candidate.iteration, 2)
        third = self.advance(resumed)
        self.assertEqual(third.candidate, second.candidate)
        self.assertEqual(resumed.latest(), third)
        work = run.store.iteration(3)
        self.assertEqual(load(work.collection)["startIndex"], 2)
        self.assertEqual(load(work.collection)["teacherIteration"], 2)
        self.assertEqual(load(run.store.iteration(2).collection)["teacherAge"], 1)
        self.assertEqual(load(work.metrics)["training"]["totalSteps"], 1)
        self.assertFalse(work.matches.exists())
        with run.store.writer(), self.assertRaisesRegex(ValueError, "writer lock"), run.store.writer():
            self.fail("Second writer unexpectedly acquired the directory")
        with run.store.writer():
            self.assertEqual(audit(run.store)["games"], 3)
        run.store.iteration(1).metrics.write_text("{}", encoding="utf-8")
        self.assertEqual(resumed.latest(), third)
        with self.assertRaisesRegex(ValueError, "Iteration 1 damaged"):
            audit(run.store)

    def test_deferred_move_survives_restart_and_eviction(self):
        cfg = small_go()
        cfg["seed"] = 2  # Draw the two-prefix move first, then the one-prefix move.
        rules = cfg["sources"][0]["recipe"]["rules"]
        rules.update(forcedPassOnly=True, maxPlies=2)
        rules["turns"][0]["stones"] = [1, 2]
        cfg["search"].update(games=1)
        cfg["training"].update(validation=0, windowGames=1, samplesPerFresh=0.5)
        run = self.start("deferred", cfg)
        self.assertIsNone(self.advance(run).candidate)
        self.assertEqual(load(run.store.iteration(1).metrics)["training"]["deferredRows"], 2)
        self.advance(resume(run.store.root, self.runtime, None))
        metrics = load(run.store.iteration(2).metrics)["training"]
        self.assertEqual((metrics["steps"], metrics["samples"], metrics["effectiveWeight"]), (1, 3, 2))
        heads = metrics["headSums"]
        value = sum(heads[h] for h in ("value", "valueLong", "valueMedium", "valueShort")) / 4
        self.assertAlmostEqual(heads["valueLoss"], value, places=5)
        weighted = heads["policy"] + value + run.training.ownership * heads["ownership"]
        self.assertAlmostEqual(weighted / metrics["effectiveWeight"], metrics["loss"], places=5)
        self.assertEqual(metrics["batches"], [dict(decisions=2, rows=3, count=1)])
        games = [load(run.store.iteration(i).dataset)["games"][0]["raw"] for i in (1, 2)]
        self.assertEqual(metrics["trace"], digest(encoded([games[0], 0]) + encoded([games[1], 1])))
        self.assertEqual(metrics["initialCalibration"]["before"]["16"]["games"], 1)
        info = self.runtime.inspect(run.store.iteration(2).export)
        self.assertEqual(info["training"]["drawsThisRun"][0]["decisions"], 2)

    def test_held_out_family_and_zero_weight_ownership_transfer(self):
        import torch
        cfg = small_go()

        def rectangle(width):
            recipe = copy.deepcopy(cfg["sources"][0]["recipe"])
            recipe["board"]["source"] = f"rectB({width}, 4);"
            return recipe

        cfg["alternatives"] = [rectangle(6)]
        cfg["sources"] = [dict(family=str(n), recipe=rectangle(n)) for n in (4, 5)]
        cfg["training"].update(splitBy="topology", familyWeights={"4": 2, "5": 5}, sampleBy="decision")
        run = self.start("coverage", cfg)
        window = self.window(run)
        self.assertEqual(len(window.coverage["alternatives"]), 1)
        self.assertCountEqual([s["status"] for s in window.coverage["sources"]], ["trainable", "held-out"])
        data = Dataset(run.store, self.runtime.runner, window.games, run.training)
        label, = data.families
        self.assertEqual(window.coverage["families"][label]["probability"], 1)
        self.assertEqual(data.weights, [1])
        trainer = load_trainer(run, run.latest(), "cpu")
        valid = trainer.validate(data)
        self.assertGreater(valid["overall"]["uniformPolicy"], 0)
        phases = [v for k, v in valid.items() if k.startswith("phase.")]
        self.assertEqual(sum(s["rows"] for s in phases), valid["overall"]["rows"])
        self.assertTrue(all("valueShort" in s and "valueShortFinal" in s for s in phases))
        self.assertEqual(trainer.fit(data, window.fresh_rows)["decisions"], {label: 2})

        cfg["training"]["ownership"] = 0
        cfg["network"]["auxiliary"] = True
        child = self.start("zero", cfg, run.store.initial)
        self.assertEqual(child.spec["network"], run.spec["network"])
        transfer = load_trainer(child, child.latest(), "cpu")
        original = copy.deepcopy(transfer.model.ownership.state_dict())
        transfer.fit(data, window.fresh_rows)
        torch.testing.assert_close(transfer.model.ownership.state_dict(), original, rtol=0, atol=0)
        torch.testing.assert_close(transfer.candidate().ownership.state_dict(), original, rtol=0, atol=0)
        cfg["network"]["auxiliary"] = False
        with self.assertRaisesRegex(ValueError, "network.auxiliary"):
            self.start("mismatch", cfg, run.store.initial)

    def test_family_weights_and_parent_split_survive_offline_union(self):
        cfg = small_go()
        source, = cfg["sources"]
        cfg["sources"] = [dict(source, family=f) for f in ("rare", "common")]
        cfg["search"].update(games=6)
        cfg["training"].update(windowGames=2, familyWeights={"rare": 3})
        parent = self.start("producer", cfg)
        self.advance(parent)
        work = parent.store.iteration(1)
        saved = load(work.dataset)
        self.assertEqual(saved["summary"]["starts"], 1)
        self.assertGreater(saved["summary"]["setupDigests"], 1)
        raw = list((parent.store.data / "games").glob("*.jsonl"))
        cfg["sources"].reverse()
        cfg["sources"].append(dict(source, family="absent"))
        cfg["training"]["familyWeights"]["absent"] = 9
        cfg["seed"] += 1
        child = self.start("warm", cfg, work.weights, [*raw, work.dataset, raw[0]])
        window = self.window(child)
        history = parent.store.splits.read(saved["splitHistory"]["head"])
        self.assertEqual(len(window.games), 6)
        self.assertEqual([g["partition"] for g in window.games], [history[g["lineage"]] for g in window.games])
        self.assertEqual(window.coverage["families"]["rare"]["probability"], 0.75)
        self.assertEqual(window.coverage["families"]["absent"]["probability"], 0)
        self.assertEqual([s["family"] for s in window.coverage["sources"] if s["status"] == "missing"], ["absent"])
        self.assertEqual([g["family"] for g in window.games], ["rare", "common"] * 3)
        cfg["encoderOptions"] = {"pastOccu": 4}
        with self.assertRaisesRegex(ValueError, "encoderOptions"):
            self.start("incompatible-history", cfg, work.weights)
        cfg["network"] = dict(kind="residual-cnn-v1", width=8, layers=1)
        cfg["grid"] = dict(sideLens=[4, 4])
        cnn = self.start("cnn", cfg, retrain=[work.dataset, work.dataset])
        converted = self.window(cnn)
        replay = json.loads(subprocess.check_output([
            self.runtime.runner, "replay", "--input", raw[0], "--features", "--learner", cnn.store.manifest]))
        for field in ("grid", "encoderOptions", "layout"):
            self.assertEqual(replay["contract"][field], cnn.spec[field])
        self.assertEqual({g["trajectory"] for g in converted.games}, {g["trajectory"] for g in saved["games"]})
        self.assertTrue({g["features"] for g in converted.games}.isdisjoint(g["features"] for g in saved["games"]))
        self.assertEqual([g["family"] for g in converted.games],
                         [g["family"] for g in sorted(saved["games"], key=lambda g: g["key"])])
        bad = self.base / "conflict.jsonl"
        save_json(bad, dict(load(raw[0]), seed=11))
        with self.assertRaisesRegex(ValueError, "Different records"):
            restore_import([dict(path=str(p), digest=file_digest(p)) for p in [raw[0], bad]], self.base / "bad.jsonl")
        save_json(bad, dict(load(raw[1]), setupDigest="damaged"))
        rejected = self.start("rejected", cfg, retrain=[raw[0], raw[0], bad])
        with self.assertRaisesRegex(ValueError, "conflict.jsonl"):
            self.window(rejected)
        diagnostic = load(rejected.store.iteration(1).folder / "rejected.json")
        self.assertEqual((diagnostic["path"], diagnostic["accepted"]), (str(bad), 1))
        self.assertEqual(rejected.latest().iteration, 0)

    def test_extracted_lineage_survives_an_unplayed_branch(self):
        cfg = small_go()
        run = self.start("original", cfg)
        window = self.window(run)
        game = window.games[0]
        saved = self.base / "saved.json"
        raw = run.store.data / "games" / (game["raw"] + ".jsonl")
        replay = [self.runtime.runner, "replay", "--input", raw]
        deeper = json.loads(subprocess.check_output([*replay, "--features", "--past-occu", "4"]))
        self.assertEqual(deeper["contract"]["encoderOptions"], {"pastOccu": 4})
        self.assertEqual(deeper["trajectory"], game["trajectory"])
        subprocess.run([*replay, "--extract", str(game["key"][2]), saved], check=True)
        tree = dict(load(saved), head=0)
        shorter = copy.deepcopy(tree)
        shorter["tree"]["nodes"].pop()
        cfg["sources"] = [dict(recipe=r, family="related") for r in (shorter, tree)]
        branches = self.window(self.start("branch", cfg))
        self.assertEqual(len({g["recipe"] for g in branches.games}), 2)
        self.assertEqual({g["group"] for g in branches.games}, {game["group"]})
        self.assertEqual({g["partition"] for g in branches.games}, {"train"})

    def test_grid_preflight_uses_real_indices_and_seat_pairs(self):
        cfg = small_go()
        recipe = cfg["sources"][0]["recipe"]
        recipe["board"]["source"] = "rectB(randInt(3,4), 4);"
        path = self.base / "random.json"
        save_json(path, recipe)
        schedule = Schedule("run", path, 20261218, 100)
        grid = dict(sideLens=[3, 4], embedScale=1, connPx=0)
        self.runtime.preflight(schedule, "train", range(4, 5), grid)
        for split, first, n in [("train", 7, 1), ("match", 2, 2)]:
            with self.assertRaisesRegex(ValueError, f"{split} task {first}.*board seed.*setup seed.*4, 4"):
                self.runtime.preflight(schedule, split, range(first, first + n), grid)

    def test_opening_only_pairs_cannot_pass_and_sampler_decisions_count(self):
        cfg = small_go()
        cfg["evaluation"] = dict(pairs=2, visits=3, opening=4, opponents={"random-no-eye-fill": 0}, incumbent=0)
        run = self.start("short", cfg)
        progress = self.advance(run)
        self.assertIsNone(progress.incumbent)
        work = run.store.iteration(1)
        result, = load(work.matches)
        self.assertIsNone(result["adjustedScore"])
        score = result["scores"]["overall"]
        self.assertEqual((score["pairs"], score["automaticGames"], score["score"]), (0, 4, None))
        # Leave one decision for each player across a reversed pair.
        path = self.base / "one.jsonl"
        self.runtime.play(path, "match", "--config", run.store.evaluation, "--model", work.export,
                          "--against", "random-no-eye-fill", "--opening", 2, "--visits", 3, "--games", 2)
        scored = report(path, (progress.candidate.onnx, None))["overall"]
        self.assertEqual((scored["pairs"], scored["decisions"]), (1, [1, 1]))
        self.assertIsNone(scored["fixedMixSE"])
        with self.assertRaisesRegex(ValueError, "pinned matchup"):
            report(path, (None, None))
        # Within-source scores can be constant even with large differences
        # between sources. This is a scoring fixture, independent of the rules.
        games = [json.loads(line) for line in path.read_bytes().splitlines()]
        with path.open("wb") as out:
            for i in range(8):
                game = games[i % 2]
                game["index"] = i
                game["origin"]["source"] = i // 4
                game["result"]["winners"] = [game["seatPlayers"].index(i // 4)]
                out.write(encoded(game) + b"\n")
        fixed = report(path)["overall"]
        self.assertEqual((fixed["score"], fixed["fixedMixSE"]), (0.5, 0))
        self.assertGreater(fixed["pairedSE"], 0)
        self.assertEqual(audit(run.store)["matches"], 1)
        (work.folder / result["path"]).write_bytes(b"")
        with self.assertRaisesRegex(ValueError, "match records"):
            audit(run.store)

    def test_reference_identity_is_pinned(self):
        cfg = small_go()
        ref = self.start("reference", cfg).store.initial
        short_timeout = Runtime(self.runtime.runner, 1, 1, 1, "cpu", inference_timeout_ms=1)
        with self.assertRaisesRegex(ValueError, "timed out"):
            short_timeout.bind(ref.parent / "recipes.json", "opponent", str(ref))
        cfg["evaluation"] = dict(pairs=1, visits=2, opponents={str(ref): 0.5}, incumbent=0.5)
        run = self.start("against", cfg)
        self.assertEqual(run.evaluation.bindings[str(ref)]["model"], file_digest(ref))
        altered = load_torch(ref, file_digest(ref))
        next(iter(altered["weights"].values())).add_(1)
        save_torch(ref, altered)
        with self.assertRaisesRegex(ValueError, "opponentBindings"):
            resume(run.store.root, self.runtime, None)


if __name__ == "__main__":
    unittest.main()
