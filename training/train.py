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
from collection import collect
from data_window import Window
from dataset import Dataset
from native import Runtime, Schedule
from optimizer import Trainer
from options import positive
from portable import export
from promotion import compare_players
from run_state import initialize, resume, Run
from run_store import Iteration, Progress


def write_candidate(run: Run, work: Iteration, trainer: Trainer, dataset: Dataset, window: Window):
    model = deepcopy(trainer.candidate()).cpu().eval()
    provenance = {
        "sources": [{k: s[k] for k in ("family", "recipe", "keys")} for s in run.catalog["sources"]],
        "alternatives": [s["keys"] for s in run.catalog["alternatives"]],
        "drawsThisRun": trainer.sampler.training_sources(),
        "offline": bool(run.retrain), "warmStart": run.warm_start,
    }
    save_torch(work.weights, {"spec": run.spec, "weights": model.state_dict(), "splitHistory": window.history,
                              "data": run.store.data_reference(work), "training": provenance})
    with staging(work.export) as path:
        rows = list(islice(dataset.export_examples(), 4))
        example = Batch(rows, trainer.extras, "cpu").inputs
        export(path, model, run.spec, example, training=provenance)


def train_iteration(runtime: Runtime, run: Run, trainer: Trainer, previous: Progress):
    store = run.store
    work = store.iteration(previous.iteration + 1)
    plan = run.collection(previous)
    gate = run.evaluation
    seed = run.seed if not gate or gate.reuseOpenings else (run.seed + work.number - 1) % 2**64
    matches = Schedule(run.id, store.evaluation, seed, run.search.maxEvents)
    if plan.teacher:
        count = len(plan.search.indices(work.number))
        print(f"Iteration {work.number}   games {count}   teacher {plan.teacher.argument}", flush=True)
    else:
        print(f"Iteration {work.number}   offline replay", flush=True)
    fresh, reports = collect(store, work, runtime, plan)
    window = run.freeze(work, fresh, previous)
    print(f"Verified {len(fresh)} games   {window.fresh_rows} fresh training rows   {len(window.games)} in window",
          flush=True)
    dataset = Dataset(store, runtime.runner, window.games, run.training)
    training = trainer.fit(dataset, window.fresh_rows)
    trained = training["steps"] > 0
    if not trained and run.retrain:
        raise ValueError(f"Frozen dataset cannot produce an update ({training['constraint']}). "
                         "Check the split, search decisions and samplesPerFresh.")
    validation = trainer.validate(dataset) if trained else {}
    if trained:
        held = validation.get("overall")
        detail = f"policy {held['policy']:.5f}, value {held['value']:.5f}" if held else "unavailable"
        print(f"Training   steps {training['steps']}   rows {training['samples']}   "
              f"loss {training['loss']:.5f}   validation {detail}", flush=True)
    save_json(work.metrics, {
        "collection": reports, "training": training, "validation": validation,
        "workers": runtime.workers, "slots": runtime.slots, "batch": runtime.batch,
    })
    save_torch(work.state, trainer.state())
    if not trained:
        result = store.publish(run.id, run.digest, work, previous, promoted=None)
        print(f"Committed collection {work.number} without an update ({training['constraint']})", flush=True)
        return result
    write_candidate(run, work, trainer, dataset, window)
    incumbent = store.candidate(previous.incumbent, export=True) if previous.incumbent else None
    promoted = compare_players(runtime, matches, work, gate, incumbent)
    result = store.publish(run.id, run.digest, work, previous, promoted=promoted)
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
    runtime = Runtime(args.runner.resolve(), args.workers, args.games_per_worker, args.batch_size, args.device,
                      wait_us=args.wait_us, cache_mib=args.cache_mib, batch_mib=args.batch_mib,
                      inference_timeout_ms=args.inference_timeout_ms)
    positive(iterations=args.iterations)
    if args.resume:
        if args.retrain or args.warm_start:
            raise ValueError("Resume restores the committed data and optimizer")
        run = resume(folder, runtime, args.config, overrides=args.overrides)
    else:
        if not args.config:
            raise ValueError("Specify --config for a new run")
        if args.retrain and args.iterations != 1:
            raise ValueError("Retraining uses one frozen dataset and one sample budget")
        run = initialize(folder, runtime, args.config, args.warm_start, args.retrain, overrides=args.overrides)
    if run.retrain and args.iterations != 1:
        raise ValueError("Retraining uses one frozen dataset and one sample budget")
    with run.store.writer():
        progress = run.latest()
        trainer = load_trainer(run, progress, runtime.device)
        while progress.iteration < args.iterations:
            progress = train_iteration(runtime, run, trainer, progress)


if __name__ == "__main__":
    execute(args)
