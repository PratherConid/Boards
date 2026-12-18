"""Run a complete iteration, including collection, optimization, export and promotion."""

import argparse
from copy import deepcopy
from itertools import islice
from pathlib import Path

from runtime import bootstrap, inside

if __name__ == "__main__":
    bootstrap()

from artifacts import load_torch, save_json, save_torch, staging
from batches import Batch
from collection import collect, snapshot
from dataset import Dataset
from native import Runtime, Schedule, default_runner
from optimizer import Trainer
from options import positive
from portable import export
from promotion import compare_players
from run_state import initialize, resume, Run
from run_store import Progress
from settings import compare


def train_iteration(runtime: Runtime, run: Run, trainer: Trainer, previous: Progress):
    store = run.store
    work = store.iteration(previous.iteration + 1)
    plan = run.collection(previous)
    print(f"Iteration {work.number}   teacher {plan.teacher}", flush=True)
    fresh, reports = collect(store, work, runtime, plan)
    window, rows = snapshot(store, work, fresh, store.window(previous), run.training, run.seed,
                            offline=bool(run.retrain))
    print(f"Verified {len(fresh)} games   {rows} fresh training rows   {len(window)} in window", flush=True)
    dataset = Dataset(store, runtime.runner, window, run.training)
    training = trainer.fit(dataset, rows)
    validation = trainer.validate(dataset)
    print(f"Training {training}   validation {validation.get('overall', 'unavailable')}", flush=True)
    save_json(work.metrics, {
        "collection": reports, "training": training, "validation": validation,
        "workers": runtime.workers, "slots": runtime.slots, "batch": runtime.batch,
    })
    save_torch(work.state, trainer.state())
    model = deepcopy(trainer.candidate()).cpu().eval()
    save_torch(work.weights, {"spec": run.spec, "weights": model.state_dict()})
    with staging(work.export) as path:
        rows = list(islice(dataset.validation(), 4))
        example = Batch(rows, trainer.extras, "cpu").inputs if rows else None
        export(path, model, run.spec, example)
        compare(run.spec, runtime.inspect(path), "export")

    incumbent = store.candidate(previous.incumbent, export=True) if previous.incumbent else None
    seed = run.seed
    if run.evaluation and not run.evaluation.reuseOpenings:
        seed = (seed + work.number - 1) % 2**64
    matches = Schedule(run.id, store.evaluation, seed, run.search.maxEvents)
    promoted = compare_players(runtime, matches, work, run.evaluation, incumbent)
    result = store.publish(run.id, run.digest, work, previous.incumbent, promoted)
    print(f"Committed iteration {work.number}   promoted {promoted}", flush=True)
    return result


def load_trainer(run: Run, progress: Progress, device: str) -> Trainer:
    if not progress.iteration:
        initial = load_torch(run.store.initial, run.initial_weights)
        return Trainer(run.spec, run.training, run.seed, device, initial["weights"])
    trainer = Trainer(run.spec, run.training, run.seed, device)
    trainer.restore(run.store.restore(progress))
    return trainer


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
        if args.retrain and args.iterations != 1:
            raise ValueError("Retraining uses one frozen dataset and one sample budget")
        run = initialize(folder, runtime, args.config, args.warm_start, args.retrain)
    if run.retrain and args.iterations != 1:
        raise ValueError("Retraining uses one frozen dataset and one sample budget")
    progress = run.latest()
    trainer = load_trainer(run, progress, runtime.device)
    while progress.iteration < args.iterations:
        progress = train_iteration(runtime, run, trainer, progress)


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
