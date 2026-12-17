"""Run a complete iteration, including collection, optimization, export and promotion."""

import argparse
from copy import deepcopy
from itertools import islice
from pathlib import Path

from runtime import bootstrap, inside

bootstrap()

from artifacts import file_digest, load_torch, save_json, save_torch, staging
from batches import Batch
from collection import collect, snapshot
from dataset import Dataset
from native import Runtime, default_runner, invoke
from optimizer import Trainer
from portable import export
from promotion import compare_players
from run_state import commit, directory, initialize, latest, resume
from settings import compare, load, positive


def train_iteration(folder, runtime, run, trainer, previous, prior_data):
    number = previous["iteration"] + 1
    cfg = run["settings"]
    work = inside(folder / directory(number))
    incumbent = previous["incumbent"]
    teacher = {"id": cfg["search"]["teacher"], "model": None}
    if incumbent:
        model = folder / incumbent["directory"] / "candidate.pt"
        if file_digest(model) != incumbent["weights"]:
            raise ValueError("Self-play teacher has changed")
        teacher = {"id": "neural", "model": incumbent["weights"]}
    print(f"Iteration {number}   teacher {teacher}", flush=True)
    fresh, reports = collect(folder, work, runtime, run, number, teacher, incumbent)
    window, rows = snapshot(work, fresh, prior_data, cfg, offline=bool(run["retrain"]))
    print(f"Verified {len(fresh)} games   {rows} fresh training rows   {len(window)} in window", flush=True)
    dataset = Dataset(folder / "data", window, cfg["training"])
    training = trainer.fit(dataset, rows)
    validation = trainer.validate(dataset)
    print(f"Training {training}   validation {validation['overall']}", flush=True)
    save_json(work / "metrics.json", {
        "collection": reports, "training": training, "validation": validation,
        "workers": runtime.workers, "slots": runtime.slots, "batch": runtime.batch,
    })
    save_torch(work / "state.pt", trainer.state())
    model = deepcopy(trainer.candidate()).cpu().eval()
    save_torch(work / "candidate.pt", {"spec": run["spec"], "weights": model.state_dict()})
    with staging(work / "candidate.onnx") as path:
        example = Batch(list(islice(dataset.validation(), 4)), trainer.extras, "cpu")
        export(path, model, run["spec"], example.inputs)
        # The deployment reader must accept the same contract before a
        # candidate can enter a match or appear in a committed iteration.
        deployed = invoke(runtime.runner, "inspect", path)
        compare(run["spec"], deployed["spec"], "export")
    promoted = compare_players(runtime, folder, work, run, incumbent)
    result = commit(folder, work, run, previous, number, promoted)
    print(f"Committed iteration {number}   promoted {promoted}", flush=True)
    return result


def execute(args):
    folder = inside(args.run)
    runtime = Runtime(args.runner.resolve(), args.workers, args.games_per_worker, args.batch_size, args.device)
    positive(workers=runtime.workers, slots=runtime.slots, batch=runtime.batch, iterations=args.iterations)
    if args.resume:
        if args.retrain or args.warm_start:
            raise ValueError("Resume restores the committed data and optimizer")
        run = resume(folder, runtime, args.config)
    else:
        if not args.config:
            raise ValueError("Specify --config for a new run")
        run = initialize(folder, runtime, args.config, args.warm_start, args.retrain)
    if run["retrain"] and args.iterations != 1:
        raise ValueError("Retraining uses one frozen dataset and one sample budget")
    previous = latest(folder, run)
    initial = load_torch(folder / "warm.pt", run["warm"])["weights"] if run["warm"] else None
    trainer = Trainer({**run["settings"], "spec": run["spec"]}, runtime.device, initial)
    if previous["iteration"]:
        work = folder / directory(previous["iteration"])
        trainer.restore(load_torch(work / "state.pt", previous["files"]["state.pt"]))
    while previous["iteration"] < args.iterations:
        data = load(folder / directory(previous["iteration"]) / "dataset.json") if previous["iteration"] else {}
        previous = train_iteration(folder, runtime, run, trainer, previous, data)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--run", type=Path, required=True)
    parser.add_argument("--config", type=Path)
    parser.add_argument("--runner", type=Path, default=default_runner())
    parser.add_argument("--resume", action="store_true")
    parser.add_argument("--warm-start", type=Path)
    parser.add_argument("--retrain", type=Path, nargs="+", default=[])
    parser.add_argument("--iterations", type=int, default=1, help="Total iterations to complete, including any already committed")
    parser.add_argument("--workers", type=int, default=2)
    parser.add_argument("--games-per-worker", type=int, default=3)
    parser.add_argument("--batch-size", type=int, default=16)
    parser.add_argument("--device", choices=("cpu", "cuda"), default="cpu")
    execute(parser.parse_args())


if __name__ == "__main__":
    main()
