"""Integration tests against a release boards-ai runner and temporary local data."""

import copy
import json
import tempfile
import unittest
from itertools import islice
from pathlib import Path

from runtime import ROOT, bootstrap

bootstrap()

import torch

from artifacts import file_digest, inside, load_torch, save_json
from batches import Batch
from collection import collect
from dataset import Dataset
from splits import partition
from native import Runtime, default_runner, verified
from architectures import create_model
from networks import GraphNetwork
from optimizer import Trainer
from orientation import reorient
from portable import export, probe, sample
from run_state import initialize, resume
from settings import expand, load
from test_transport import check_transport
from train import load_trainer, train_iteration


class Training(unittest.TestCase):
    def test_mixed_graphs_are_independent_and_equivariant(self):
        layout = {"vertex": ["x", "y"], "global": ["turn"], "extras": ["finish"],
                  "values": ["actor"], "ownership": []}
        torch.manual_seed(27)
        network = GraphNetwork(layout, 16, 2, False).eval()
        inputs = sample(layout, (1, 4, 2))
        x, context, sources, targets, degree, graph, sizes = inputs
        sites, extras, values = network(*inputs)[:3]
        # Node 0 has no edges. Check both singleton and connected components.
        for i in range(3):
            mask = graph == i
            keep = mask[sources]
            first = mask.nonzero()[0]
            part = network(x[mask], context[i:i+1], sources[keep] - first, targets[keep] - first,
                           degree[mask], graph[mask] * 0, sizes[i:i+1])
            for actual, expected in zip(part[:3], (sites[mask], extras[i:i+1], values[i:i+1]), strict=True):
                torch.testing.assert_close(actual, expected)
        order = torch.randperm(len(x))
        inverse = order.argsort()
        changed = network(x[order], context, inverse[sources], inverse[targets], degree[order], graph[order], sizes)
        for actual, expected in zip(changed[:3], (sites[order], extras, values), strict=True):
            torch.testing.assert_close(actual, expected)

    def test_grid_slots_preserve_vertices_and_isolate_boards(self):
        recipe = load(ROOT / "training/go-cnn-run.json")
        layout = {"vertex": ["x", "y"], "global": ["turn"], "extras": ["stone", "finish"],
                  "values": ["a", "b"], "ownership": ["empty", "a", "b"]}
        for sides in ([5, 3], [4, 2, 3]):
            with self.subTest(sides=sides):
                spec = {"grid": dict(recipe["grid"], sideLens=sides, connPx=2),
                        "network": dict(recipe["network"], auxiliary=True, temporal=True, width=8), "layout": layout}
                model = create_model(spec)
                x, context, slots, geometry = probe(spec, (1, 4))
                sites, extras, values, owners = model(x, context, slots, geometry)[:4]
                # Reverse the vertex IDs of just the second board.
                part = model(x[1:].flip(0), context[1:], slots[1:].flip(0) - model.cells, geometry[1:])
                expected = sites[1:].flip(0), extras[1:], values[1:], owners[1:].flip(0)
                for actual, alone in zip(part[:4], expected, strict=True):
                    torch.testing.assert_close(actual, alone)
                self.assertEqual(tuple(owners.shape), (5, 3))

    def test_grid_orientation_moves_sites_and_edge_pixels_together(self):
        geometry = torch.zeros(2, 8, 9)
        slots = torch.tensor([0, 3, 9])
        geometry.view(16, 9)[slots, 0] = 1
        geometry[0, 3, 2] = 0.75
        # Transform both cells and subpixels by (z, y, x) -> (1-y, x, z).
        inputs = None, None, slots, geometry
        _, _, moved, image = reorient(inputs, (2, 2, 2), 2, (1, 2, 0), (0,))
        self.assertEqual(moved.tolist(), [4, 2, 14])
        self.assertEqual(image[0, 2, 7], 0.75)
        self.assertEqual(image.view(16, 9)[moved, 0].sum(), 3)

    def test_cnn_replays_real_3d_geometry_and_exports(self):
        runtime = Runtime(default_runner(), 1, 2, 4, "cpu")
        config = load(ROOT / "training/go-cnn-run.json")
        recipe = load(ROOT / "training/go.json")
        recipe["board"]["source"] = "cublatB(3, 2, 2);"
        config.update(sources=[{"recipe": recipe}], encoderOptions={"pastOccu": 8},
                      grid={"sideLens": [5, 3, 3], "embedScale": 2, "connPx": 2}, evaluation=None)
        config["search"].update(games=6, visits=4, cheapVisits=1)
        with tempfile.TemporaryDirectory(dir=inside(ROOT / "checkpoints")) as name:
            folder = Path(name)
            save_json(folder / "config.json", config)
            run = initialize(folder / "run", runtime, folder / "config.json", None, [])
            work = run.store.iteration(1)
            games, _ = collect(run.store, work, runtime, run.collection(run.latest()))
            window = run.freeze(work, games, run.latest())
            data = Dataset(run.store, runtime.runner, window.games, run.training)
            rows = list(islice(data.validation(), 2))
            batch = Batch(rows, len(run.spec["layout"]["extras"]), "cpu")
            nodes, _, slots, geometry = batch.inputs
            # The 45-cell grid fixes six liberty channels even on this 12-node draw.
            self.assertEqual(nodes.shape, (24, 6 + 6 + 8 * 3))
            self.assertEqual(tuple(geometry.shape), (2, 45, 9))
            self.assertEqual(geometry[:, :, 0].sum(), 24)
            self.assertTrue(geometry[:, :, 1:].any())
            torch.testing.assert_close(slots[:12] + 45, slots[12:])
            model = create_model(run.spec)
            prediction = model(*batch.inputs)
            self.assertEqual(prediction.temporal.shape, (2, 3, 2))
            prediction.temporal.retain_grad()
            batch.objective(prediction, run.training).loss.backward()
            self.assertTrue((prediction.temporal.grad.abs().sum(dim=(0, 2)) > 0).all())
            serving = model(*batch.inputs, ownership=False, temporal=False)
            self.assertIsNone(serving.ownership)
            self.assertIsNone(serving.temporal)
            torch.testing.assert_close(serving.values, prediction.values)
            export(folder / "cnn.onnx", model, run.spec, batch.inputs)
            self.assertEqual(run.spec["encoderOptions"],
                             {"nBound": 45, "pastOccu": 8})
            check_transport(self, folder / "cnn.onnx", model, run.spec, rows)

    def test_recovery_masks_optimizer_and_real_export(self):
        runtime = Runtime(default_runner(), 1, 2, 4, "cpu")
        config = load(ROOT / "training/go-run.json")
        for row in config["sources"]:
            row["recipe"] = load(ROOT / "training" / row["recipe"])
        config["search"].update(games=4, visits=8, cheapProbability=0)
        config["training"].update(steps=2, batch=4)
        config["evaluation"] = None
        with tempfile.TemporaryDirectory(dir=inside(ROOT / "checkpoints")) as name:
            base = Path(name)
            source, folder = base / "config.json", base / "run"
            save_json(source, config)
            run = initialize(folder, runtime, source, None, [], overrides={"search.initialGames": 6})
            work = run.store.iteration(1)
            games, reports = collect(run.store, work, runtime, run.collection(run.latest()))
            window = run.freeze(work, games, run.latest())
            count = window.fresh_rows
            self.assertEqual([g["key"][2] for g in games], list(range(6)))
            self.assertEqual(reports["attempts"][0]["runtime"]["inference"], [])
            self.assertGreater(count, 0)
            for game in games:
                teacher, = game["teachers"]
                self.assertEqual((teacher["evaluator"], teacher["model"], teacher["encoder"], teacher["kind"]),
                                 ("uniform", None, None, "mcts"))
            # Keep complete records in non-sequential order and interrupt one line.
            shard = work.folder / "selfplay-00000.partial"
            lines = shard.read_bytes().splitlines(keepends=True)
            shard.write_bytes(lines[3] + lines[1] + lines[0][:10])
            shard.with_suffix(".stats").unlink()
            restarted = Runtime(default_runner(), 2, 1, 4, "cpu")
            resumed = resume(folder, restarted, None)
            # Serialization order is significant for the exported checkpoint ID.
            self.assertEqual(json.dumps(run.spec), json.dumps(resumed.spec))
            repaired, stats = collect(resumed.store, work, restarted, resumed.collection(resumed.latest()))
            self.assertEqual((stats["verifiedGames"], stats["gamesMissingTelemetry"]), (6, 2))
            self.assertEqual(stats["attempts"][1]["runtime"]["games"], 4)
            self.assertEqual(sorted(i for a in stats["attempts"] for i in a["indices"]), list(range(6)))
            self.assertEqual(games, repaired)
            self.assertEqual(window, resumed.freeze(work, repaired, resumed.latest()))

            data = Dataset(run.store, runtime.runner, window.games, run.training)
            cached = run.store.data / "features" / (data.valid[0]["features"] + ".npz")
            cached.unlink()
            trainer = load_trainer(resumed, resumed.latest(), "cpu")
            initial = load_torch(run.store.initial, run.initial_weights)
            torch.testing.assert_close(trainer.model.state_dict(), initial["weights"], atol=0, rtol=0)
            batch = Batch(list(islice(data.validation(), 4)), trainer.extras, "cpu")
            self.assertTrue(cached.exists())
            output = trainer.model(*batch.inputs)
            with self.assertRaisesRegex(ValueError, "Value head"):
                batch.losses(output._replace(values=output.values[:, :1]))
            mask = torch.ones(output[0].numel() + output[1].numel(), dtype=torch.bool)
            mask[batch.legal] = False
            self.assertTrue(mask.any())
            modified = torch.cat((output[0], output[1].flatten())).detach()
            modified[mask] = 1e6
            sites, extras = modified.split((output[0].numel(), output[1].numel()))
            torch.testing.assert_close(batch.log_probs(output), batch.log_probs((sites, extras)))

            trainer.fit(data, count)
            restored = Trainer(run.spec, run.training, run.seed, "cpu")
            restored.restore(copy.deepcopy(trainer.state()))
            expected = trainer.fit(data, count)
            actual = restored.fit(data, count)
            self.assertEqual(actual["trace"], expected["trace"])
            torch.testing.assert_close(trainer.candidate().state_dict(), restored.candidate().state_dict())
            export(base / "candidate.onnx", restored.candidate(), run.spec, batch.inputs)
            rows = [next(data.get(g).decision(0, g["family"])) for g in window.games]
            self.assertGreater(len({r.size for r in rows}), 1)
            check_transport(self, base / "candidate.onnx", restored.candidate(), run.spec, rows)

            with self.assertRaisesRegex(ValueError, "settings.search.initialGames"):
                resume(folder, runtime, None, overrides={"search.initialGames": 5})
            config["search"]["visits"] += 1
            save_json(source, config)
            with self.assertRaisesRegex(ValueError, "settings.search.visits"):
                resume(folder, runtime, source, overrides={"search.initialGames": 6})

    def test_rust_selfplay_through_resident_pytorch(self):
        runtime = Runtime(default_runner(), 1, 3, 3, "cpu", wait_us=100, cache_mib=0, batch_mib=1,
                          inference_timeout_ms=60000)
        with tempfile.TemporaryDirectory(dir=inside(ROOT / "checkpoints")) as name:
            folder = Path(name)
            run = initialize(folder, runtime, ROOT / "training/go-run.json", None, [],
                             overrides={"encoderOptions.pastOccu": 3})
            with self.assertRaisesRegex(ValueError, "encoderOptions.pastOccu"):
                resume(folder, runtime, None, overrides={"encoderOptions.pastOccu": 2})
            weights, games = run.store.initial, folder / "games.jsonl"
            recipes = folder / "recipes.json"
            stats = runtime.play(
                games, "selfplay", "--config", recipes, "--model", weights, "--visits", 4,
                "--indices", "1,3,6", "--seed", 2301,
            )
            service, = stats["inference"]
            self.assertEqual(service["runtime"], "PyTorch")
            self.assertEqual(service["model"], file_digest(weights))
            self.assertTrue(0 < service["batches"] <= service["evaluated"])
            self.assertLessEqual(service["largestBatch"], runtime.batch)
            self.assertEqual((service["waitUs"], service["cacheByteLimit"], service["batchByteLimit"]), (100, 0, 1 << 20))
            self.assertEqual(service["requests"], service["evaluated"] + service["hits"] + service["merged"])
            self.assertAlmostEqual(service["meanBatch"], service["evaluated"] / service["batches"])
            self.assertEqual(sum(service["batchSizes"].values()), service["batches"])
            self.assertGreater(service["vertices"], service["evaluated"])
            seen = set()
            for _, record, decoded in verified(runtime.runner, games, folder / "run.json", recipes):
                teacher, = record["teachers"]
                self.assertEqual(record["encoderOptions"], {"nBound": 81, "pastOccu": 3})
                self.assertEqual(decoded["contract"]["layout"], run.spec["layout"])
                self.assertTrue(teacher["policy"]["adaptive"])
                self.assertEqual((teacher["model"], teacher["encoder"], teacher["kind"]),
                                 (service["model"], run.spec["encoder"], "mcts"))
                self.assertEqual(len(record["examples"]), len(decoded["features"]))
                seen.add(record["index"])
            self.assertEqual(seen, {1, 3, 6})

    def test_latest_teacher_survives_resume_without_promotion(self):
        runtime = Runtime(default_runner(), 1, 2, 4, "cpu")
        cfg = load(ROOT / "training/go-cnn-run.json")
        game = load(ROOT / "training/go.json")
        game["rules"].update(seatCount=3, stones=["#112233", "#334455", "#667788"], komi=[0, 0, 0],
                             turns=[{"player": i, "stones": [i + 1]} for i in range(3)])
        game["board"]["source"] = "rectB(4, 5);"
        alternative = copy.deepcopy(game)
        alternative["board"]["source"] = "rectB(randInt(4, 8), 5);"
        cfg.update(sources=[{"recipe": game}], alternatives=[alternative], grid={"sideLens": [4, 5]}, evaluation=None)
        cfg["search"].update(initialGames=3, games=4, visits=3, cheapProbability=0, cheapVisits=1)
        cfg["network"].update(width=8, layers=1)
        cfg["training"].update(steps=1, batch=2, windowGames=1)
        with tempfile.TemporaryDirectory(dir=inside(ROOT / "checkpoints")) as name:
            config, folder = Path(name) / "input.json", Path(name) / "run"
            save_json(config, cfg)
            run = initialize(folder, runtime, config, None, [])
            trainer = load_trainer(run, run.latest(), "cpu")
            first = train_iteration(runtime, run, trainer, run.latest())
            self.assertEqual(len(load(run.store.iteration(1).dataset)["fresh"]), 3)
            self.assertIsNone(first.incumbent)
            self.assertFalse(list(run.store.iteration(1).folder.glob("*.partial")))
            run = resume(folder, runtime, config)
            work = run.store.iteration(2)
            fresh, _ = collect(run.store, work, runtime, run.collection(run.latest()))
            self.assertEqual([g["key"][2] for g in fresh], [3, 4, 5, 6])
            self.assertTrue(all(g["teachers"][0]["model"] == first.candidate.weights for g in fresh))
            window = run.freeze(work, fresh, first)
            self.assertEqual([g["partition"] for g in window.games], ["train", "valid"])

            warm = initialize(folder.parent / "warm", runtime, config, run.store.iteration(1).weights, [])
            self.assertEqual(warm.collection(warm.latest()).teacher.binding["model"], warm.initial_weights)

    def test_match_coverage_is_independent_of_training_weights(self):
        cfg = load(ROOT / "training/othello-run.json")
        cfg["sources"][0]["weight"] = 4
        with tempfile.TemporaryDirectory(dir=inside(ROOT / "checkpoints")) as name:
            path = Path(name) / "config.json"
            cfg["evaluation"]["pairs"] = 3
            save_json(path, cfg)
            settings = expand(path)
            self.assertEqual(settings["evaluation"]["pairsBySource"], [1, 1, 1])
            self.assertEqual(settings["search"]["teacherPolicy"], "latest")
            self.assertEqual(settings["search"]["initialGames"], settings["search"]["games"])
            with self.assertRaisesRegex(ValueError, "initialGames"):
                expand(path, overrides={"search.initialGames": 0})
            cfg["evaluation"]["pairs"] = 2
            save_json(path, cfg)
            with self.assertRaisesRegex(ValueError, "one pair per source"):
                expand(path)

    def test_frozen_groups_take_precedence_over_a_new_split(self):
        # Splitting the combined window from scratch can silently move earlier
        # validation games to the training partition.
        held = {"group": "earlier", "rows": 1, "partition": "valid"}
        other = {"group": "later", "rows": 1, "partition": "train"}
        self.assertEqual(partition([{"rows": 1, "group": "new"}], {}, 17, 0), {"new": "train"})
        assignments = partition([other, held], {}, 17, 0.25)
        self.assertEqual(assignments, {"earlier": "valid", "later": "train"})
        with self.assertRaisesRegex(ValueError, "Conflicting dataset partitions"):
            partition([held], {"earlier": "train"}, 17, 0.25)

    def test_write_boundary_and_empty_import(self):
        with self.assertRaisesRegex(ValueError, "outside Boards"):
            inside(ROOT / ".." / "outside.pt")
        with tempfile.TemporaryDirectory(dir=inside(ROOT / "checkpoints")) as name:
            root = Path(name)
            empty = root / "empty.jsonl"
            empty.touch()
            with self.assertRaisesRegex(ValueError, "Empty retraining source"):
                initialize(root / "run", None, ROOT / "training/go-run.json", None, [empty])
            self.assertFalse((root / "run").exists())


if __name__ == "__main__":
    unittest.main()
