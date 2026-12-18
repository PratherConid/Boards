"""Indexed self-play collection and explicit, offline-only dataset import."""

from dataclasses import dataclass
from pathlib import Path

from artifacts import checked, file_digest, save_json, staging
from dataset import import_shard, partition, summarize
from settings import compare, load
from native import Runtime, Teacher, Schedule
from options import Search, Training
from run_store import Iteration, Store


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
                if snapshot.get("format") != "boards-dataset-v2":
                    raise ValueError(f"Expected a Boards dataset snapshot at {path}")
                for item in snapshot["games"]:
                    key = item["raw"]
                    # The raw digest survives re-encoding under a different model.
                    partitions[key] = item["partition"]
                    out.write(checked(path.parent / snapshot["data"] / "games" / (key + ".jsonl"), key))
            else:
                with path.open("rb") as stream:
                    for line in stream:
                        out.write(line.rstrip(b"\r\n") + b"\n")
    if not destination.stat().st_size:
        raise ValueError("No retraining games. Self-play was not started.")
    return partitions


@dataclass(frozen=True)
class CollectionPlan:
    schedule: Schedule
    search: Search
    spec: dict
    split: str
    teacher: Teacher | None
    retrain: list


def collect(store: Store, work: Iteration, runtime: Runtime, plan: CollectionPlan):
    search, schedule, teacher = plan.search, plan.schedule, plan.teacher
    expected = search.indices(work.number) if not plan.retrain else range(0)
    binding = teacher.binding if teacher else None
    ledger = work.collection
    identity = {"run": schedule.run, "iteration": work.number, "teacher": binding,
                "teacherPolicy": search.teacherPolicy}
    if not plan.retrain:
        identity.update(startIndex=expected.start, games=len(expected))
    if ledger.exists():
        compare(load(ledger), identity)
    else:
        save_json(ledger, identity)

    indexed = {}
    reports = []

    def ingest(path, audit=None):
        try:
            for item in import_shard(runtime.runner, path, store.data, store.manifest, plan.split, audit, binding):
                key = tuple(item["key"])
                if key in indexed:
                    raise ValueError(f"Duplicate scheduled game {key}")
                if not plan.retrain:
                    if key[:2] != (schedule.run, "train") or key[2] not in expected:
                        raise ValueError(f"Wrong scheduled task {key}")
                    compare(int(item["seed"]), schedule.seed, "run seed")
                    compare(item["plan"], search.plan(), "search plan")
                indexed[key] = item
        except Exception as error:
            save_json(work.folder / "rejected.json", {
                "path": path.name, "accepted": len(indexed), "error": str(error), "rejected": 1,
            })
            raise ValueError(f"Rejected a shard after {len(indexed)} accepted games: {error}") from error

    if plan.retrain:
        source = work.folder / "retrain.jsonl"
        partitions = restore_import(plan.retrain, source)
        ingest(source)
        # Producer-local source numbers can overlap or change between runs.
        families = {key: i for i, key in enumerate(sorted({v["recipe"] for v in indexed.values()}))}
        for item in indexed.values():
            item["family"] = families[item["recipe"]]
            if item["raw"] in partitions:
                item["partition"] = partitions[item["raw"]]
    else:
        # Incomplete attempts never enter a snapshot. Re-verify all complete
        # records under their pinned teacher before requesting any missing task.
        attempts = sorted(work.folder.glob("selfplay-*.partial"))
        for path in attempts:
            recovered = path.with_suffix(".recovered")
            if complete_lines(path, recovered):
                ingest(recovered, schedule.recipes)
            stats = path.with_suffix(".stats")
            if stats.exists():
                reports.append(load(stats))
        # The normal path sends a start and count without materializing every index.
        missing = expected
        if indexed:
            missing = [i for i in expected if (schedule.run, "train", i) not in indexed]
        if teacher is None:
            raise ValueError("Missing self-play teacher")
        for path, stats in runtime.selfplay(work.folder, len(attempts), missing, schedule, search, plan.spec, teacher):
            save_json(path.with_suffix(".stats"), stats)
            reports.append(stats)
            ingest(path)
        if len(indexed) != len(expected):
            raise ValueError("Incomplete scheduled iteration")
    return [indexed[k] for k in sorted(indexed)], reports


def snapshot(store: Store, work: Iteration, fresh, previous, options: Training, seed: int, *, offline=False):
    groups = partition(fresh, previous.get("groups", {}), seed, options.validation)
    fresh = [dict(game, partition=groups.get(game["group"], "empty")) for game in fresh]
    # Hold-out groups have an independent retention budget. Neither split
    # can evict the last game from the other. Offline snapshots stay intact.
    if offline:
        window = fresh
    else:
        games = previous.get("games", []) + fresh
        train = [item for item in games if item["partition"] == "train"]
        valid = [item for item in games if item["partition"] == "valid"]
        limit = max(1, round(options.windowGames * options.validation))
        window = train[-options.windowGames:] + valid[-limit:]
    data = {
        "format": "boards-dataset-v2", "data": store.data_reference(work),
        "games": window, "groups": groups,
        "fresh": [item["raw"] for item in fresh], "summary": summarize(fresh),
    }
    save_json(work.dataset, data)
    active = {item["raw"] for item in window if item["partition"] == "train"}
    rows = sum(item["rows"] for item in fresh if item["raw"] in active)
    return window, rows
