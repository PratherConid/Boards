"""Run a complete iteration, including collection, optimization, export and promotion."""

from copy import deepcopy
from itertools import islice

from runtime import bootstrap, inside

if __name__ == "__main__":
    # Help and argument errors need neither framework imports nor a cache directory.
    from cli import parse_args
    args = parse_args()
    bootstrap()

from artifacts import load_torch, save_json, save_torch, staging
from batches import Batch
from collection import collect, snapshot
from dataset import Dataset
from native import Runtime, Schedule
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
    if plan.teacher:
        count = len(plan.search.indices(work.number))
        print(f"Iteration {work.number}   games {count}   teacher {plan.teacher.argument}", flush=True)
    else:
        print(f"Iteration {work.number}   offline replay", flush=True)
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
        run = resume(folder, runtime, args.config, initial_games=args.initial_games)
    else:
        if not args.config:
            raise ValueError("Specify --config for a new run")
        if args.retrain and args.iterations != 1:
            raise ValueError("Retraining uses one frozen dataset and one sample budget")
        run = initialize(folder, runtime, args.config, args.warm_start, args.retrain, initial_games=args.initial_games)
    if run.retrain and args.iterations != 1:
        raise ValueError("Retraining uses one frozen dataset and one sample budget")
    progress = run.latest()
    trainer = load_trainer(run, progress, runtime.device)
    while progress.iteration < args.iterations:
        progress = train_iteration(runtime, run, trainer, progress)


if __name__ == "__main__":
    execute(args)
