"""Integration tests against a release boards-ai runner and temporary local data."""

import copy
import tempfile
import unittest
from itertools import islice
from pathlib import Path

from runtime import ROOT, bootstrap

bootstrap()

import torch

from artifacts import file_digest, inside, save_json, save_torch
from batches import Batch
from collection import collect, snapshot
from dataset import Dataset, partition
from native import Runtime, default_runner, verified
from networks import GraphNetwork, create_model
from optimizer import Trainer
from portable import export, sample
from run_state import initialize, resume
from settings import load


class Training(unittest.TestCase):
    def test_mixed_graphs_are_independent_and_equivariant(self):
        layout = {"vertex": ["x", "y"], "global": ["turn"], "extras": ["finish"],
                  "values": ["actor"], "ownership": []}
        torch.manual_seed(27)
        network = GraphNetwork(layout, 16, 2, False).eval()
        inputs = sample(layout, (1, 4, 2))
        x, context, sources, targets, degree, graph, sizes = inputs
        sites, extras, values, _ = network(*inputs)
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

    def test_recovery_masks_optimizer_and_real_export(self):
        runtime = Runtime(default_runner(), 1, 2, 4, "cpu")
        config = load(ROOT / "training/go-run.json")
        config["sources"][0]["recipe"] = load(ROOT / "training/go.json")
        config["search"].update(games=6, visits=8, cheapProbability=0)
        config["training"].update(steps=2, batch=4)
        config["evaluation"] = None
        with tempfile.TemporaryDirectory(dir=inside(ROOT / "checkpoints")) as name:
            base = Path(name)
            source, folder = base / "config.json", base / "run"
            save_json(source, config)
            run = initialize(folder, runtime, source, None, [])
            work = folder / "g-000001"
            teacher = {"id": "score-atari", "model": None}
            games, _ = collect(folder, work, runtime, run, 1, teacher, None)
            window, count = snapshot(work, games, {}, run["settings"])
            # Keep complete records in non-sequential order and interrupt one line.
            shard = work / "selfplay-00000.partial"
            lines = shard.read_bytes().splitlines(keepends=True)
            shard.write_bytes(lines[3] + lines[1] + lines[0][:10])
            shard.with_suffix(".stats").unlink()
            resumed = resume(folder, Runtime(default_runner(), 2, 1, 4, "cpu"), source)
            repaired, stats = collect(folder, work, runtime, resumed, 1, teacher, None)
            self.assertEqual(stats[0]["games"], 4)
            self.assertEqual(games, repaired)
            self.assertEqual((window, count), snapshot(work, repaired, {}, resumed["settings"]))

            settings = run["settings"]
            data = Dataset(folder / "data", window, settings["training"])
            cfg = {**settings, "spec": run["spec"]}
            trainer = Trainer(cfg, "cpu")
            batch = Batch(list(islice(data.validation(), 4)), trainer.extras, "cpu")
            output = trainer.model(*batch.inputs)
            mask = torch.ones(output[0].numel() + output[1].numel(), dtype=torch.bool)
            mask[batch.legal] = False
            self.assertTrue(mask.any())
            modified = torch.cat((output[0], output[1].flatten())).detach()
            modified[mask] = 1e6
            sites, extras = modified.split((output[0].numel(), output[1].numel()))
            torch.testing.assert_close(batch.log_probs(output), batch.log_probs((sites, extras)))

            trainer.fit(data, count)
            restored = Trainer(cfg, "cpu")
            restored.restore(copy.deepcopy(trainer.state()))
            expected = trainer.fit(data, count)
            actual = restored.fit(data, count)
            self.assertEqual(actual["trace"], expected["trace"])
            torch.testing.assert_close(trainer.candidate().state_dict(), restored.candidate().state_dict())
            export(base / "candidate.onnx", restored.candidate(), run["spec"], batch.inputs)

            config["search"]["visits"] += 1
            save_json(source, config)
            with self.assertRaisesRegex(ValueError, "settings.search.visits"):
                resume(folder, runtime, source)

    def test_rust_selfplay_through_resident_pytorch(self):
        runtime = Runtime(default_runner(), 1, 3, 3, "cpu")
        with tempfile.TemporaryDirectory(dir=inside(ROOT / "checkpoints")) as name:
            folder = Path(name)
            run = initialize(folder, runtime, ROOT / "training/go-run.json", None, [])
            model = create_model(run["spec"])
            weights, games = folder / "test.pt", folder / "games.jsonl"
            save_torch(weights, {"spec": run["spec"], "weights": model.state_dict()})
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
            seen = set()
            for _, record, decoded in verified(runtime.runner, games, folder / "run.json", recipes):
                self.assertEqual(record["teachers"], [{"id": "neural", "model": service["model"]}])
                self.assertEqual(len(record["examples"]), len(decoded["features"]))
                seen.add(record["index"])
            self.assertEqual(seen, {1, 3, 6})

    def test_frozen_groups_take_precedence_over_a_new_split(self):
        # Splitting the combined window from scratch can silently move earlier
        # validation games to the training partition.
        held = {"group": "earlier", "rows": 1, "partition": "valid"}
        other = {"group": "later", "rows": 1, "partition": "train"}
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
