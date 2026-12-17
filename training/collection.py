"""Indexed self-play collection and explicit, offline-only dataset import."""

from pathlib import Path

from artifacts import checked, file_digest, save_json, staging
from dataset import import_shard, partition, summarize
from settings import compare, grid_args, load


def complete_lines(partial: Path, recovered: Path):
    """An interrupted write can leave one incomplete final line."""
    count = 0
    with staging(recovered) as target, target.open("wb") as out, partial.open("rb") as stream:
        for line in stream:
            if not line.endswith(b"\n"):
                break
            out.write(line)
            count += 1
    return count


def restore_import(inputs, destination: Path):
    """Rebuild from raw records and retain each snapshot's held-out games."""
    partitions = {}
    with staging(destination) as tmp, tmp.open("wb") as out:
        for entry in inputs:
            path = Path(entry["path"])
            if file_digest(path) != entry["digest"]:
                raise ValueError(f"Retraining source changed: {path}")
            if path.suffix == ".json":
                snapshot = load(path)
                if snapshot.get("format") != "boards-dataset-v1":
                    raise ValueError(f"Expected a Boards dataset snapshot at {path}")
                for item in snapshot["games"]:
                    key = item["raw"]
                    # The raw digest survives re-encoding under a different model.
                    partitions[key] = item["partition"]
                    out.write(checked(path.parent.parent / "data/games" / (key + ".jsonl"), key))
            else:
                with path.open("rb") as stream:
                    for line in stream:
                        out.write(line.rstrip(b"\r\n") + b"\n")
    if not destination.stat().st_size:
        raise ValueError("No retraining games. Self-play was not started.")
    return partitions


def task_ranges(indices):
    if indices and indices[-1] - indices[0] + 1 == len(indices):
        yield ["--start-index", indices[0], "--games", len(indices)]
    else:
        for start in range(0, len(indices), 512):
            yield ["--indices", ",".join(map(str, indices[start:start + 512]))]


def collect(folder, work, runtime, run, generation, teacher, prior):
    cfg = run["settings"]
    search, training = cfg["search"], cfg["training"]
    games = search["games"]
    first = (generation - 1) * games
    expected = set(range(first, first + games))
    retrain = run["retrain"]
    ledger = work / "collection.json"
    identity = {"run": run["id"], "generation": generation, "teacher": teacher}
    if ledger.exists():
        compare(load(ledger), identity)
    else:
        save_json(ledger, identity)

    indexed = {}
    reports = []

    def ingest(path, audit=None):
        try:
            for item in import_shard(runtime.runner, path, folder / "data", folder / "run.json", training["splitBy"], audit):
                key = tuple(item["key"])
                if key in indexed:
                    raise ValueError(f"Duplicate scheduled game {key}")
                if not retrain:
                    if key[:2] != (run["id"], "train") or key[2] not in expected:
                        raise ValueError(f"Wrong scheduled task {key}")
                    compare(item["teachers"], [teacher], "teacher")
                    compare(int(item["seed"]), cfg["seed"], "run seed")
                    plan = {key: search[key] for key in ("visits", "opening", "cheapVisits", "cheapProbability")}
                    compare(item["plan"], {**plan, "timeMs": None}, "search plan")
                indexed[key] = item
        except Exception as error:
            save_json(work / "rejected.json", {
                "path": path.name, "accepted": len(indexed), "error": str(error), "rejected": 1,
            })
            raise ValueError(f"Rejected a shard after {len(indexed)} accepted games: {error}") from error

    if retrain:
        source = work / "retrain.jsonl"
        partitions = restore_import(retrain, source)
        ingest(source)
        for item in indexed.values():
            if item["raw"] in partitions:
                item["partition"] = partitions[item["raw"]]
    else:
        # Incomplete attempts never enter a snapshot. Re-verify all complete
        # records under their pinned teacher before requesting any missing task.
        attempts = sorted(work.glob("selfplay-*.partial"))
        for path in attempts:
            recovered = path.with_suffix(".recovered")
            if complete_lines(path, recovered):
                ingest(recovered, folder / "recipes.json")
            stats = path.with_suffix(".stats")
            if stats.exists():
                reports.append(load(stats))
        missing = sorted(expected - {key[2] for key in indexed})
        model = search["teacher"] if not prior else folder / prior["directory"] / "candidate.pt"
        for i, tasks in enumerate(task_ranges(missing), start=len(attempts)):
            path = work / f"selfplay-{i:05}.partial"
            stats = runtime.play(
                path, "selfplay", "--run", run["id"], "--seed", cfg["seed"],
                "--config", folder / "recipes.json", "--encoder", cfg["encoder"],
                "--model", model, "--visits", search["visits"], "--opening", search["opening"],
                "--cheap-visits", search["cheapVisits"], "--cheap-probability", search["cheapProbability"],
                "--max-events", search["maxEvents"], *grid_args(cfg), *tasks,
            )
            save_json(path.with_suffix(".stats"), stats)
            reports.append(stats)
            ingest(path)
        if len(indexed) != games:
            raise ValueError("Incomplete scheduled generation")
    return [indexed[k] for k in sorted(indexed)], reports


def snapshot(work: Path, fresh, previous, cfg, *, offline=False):
    options = cfg["training"]
    groups = partition(fresh, previous.get("groups", {}), cfg["seed"], options["validation"])
    fresh = [dict(game, partition=groups.get(game["group"], "empty")) for game in fresh]
    # An explicit offline dataset is already a complete window. Never silently
    # discard its first games because of an unrelated self-play setting.
    window = fresh if offline else (previous.get("games", []) + fresh)[-options["windowGames"]:]
    data = {
        "format": "boards-dataset-v1", "games": window, "groups": groups,
        "fresh": [item["raw"] for item in fresh], "summary": summarize(fresh),
    }
    save_json(work / "dataset.json", data)
    active = {item["raw"] for item in window if item["partition"] == "train"}
    rows = sum(item["rows"] for item in fresh if item["raw"] in active)
    return window, rows
