"""Indexed self-play collection and explicit, offline-only dataset import."""

from dataclasses import dataclass
from pathlib import Path

from artifacts import save_json, staging
from dataset import import_shard
from retrain import restore_import
from settings import compare, load
from native import Runtime, Teacher, Schedule
from options import Search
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


@dataclass(frozen=True)
class CollectionPlan:
    schedule: Schedule
    search: Search
    spec: dict
    split: str
    teacher: Teacher | None
    teacher_iteration: int
    retrain: list


def collect(store: Store, work: Iteration, runtime: Runtime, plan: CollectionPlan):
    search, schedule, teacher = plan.search, plan.schedule, plan.teacher
    expected = search.indices(work.number) if not plan.retrain else range(0)
    binding = teacher.binding if teacher else None
    ledger = work.collection
    identity = {"run": schedule.run, "iteration": work.number, "teacher": binding,
                "teacherPolicy": search.teacherPolicy}
    if not plan.retrain:
        identity.update(startIndex=expected.start, games=len(expected), teacherIteration=plan.teacher_iteration,
                        teacherAge=work.number - 1 - plan.teacher_iteration)
    if ledger.exists():
        compare(load(ledger), identity)
    else:
        save_json(ledger, identity)

    indexed = {}
    attempts = []

    def rejected(path, error):
        save_json(work.folder / "rejected.json", {
            "path": str(path), "accepted": len(indexed), "error": str(error), "rejected": 1,
        })
        return ValueError(f"Rejected {path} after {len(indexed)} verified games: {error}")

    def ingest(path, audit=None, stats=None, imported=None):
        indices = []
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
                    indices.append(key[2])
                indexed[key] = item
        except Exception as error:
            origin = imported.source(len(indexed)) if imported else None
            raise rejected(origin or path.name, error) from error
        if indices:
            if stats and stats["games"] != len(indices):
                stats = None
            attempts.append({"name": path.name, "indices": sorted(indices), "runtime": stats})

    if plan.retrain:
        source = work.folder / "retrain.jsonl"
        try:
            imported = restore_import(plan.retrain, source)
        except (OSError, ValueError) as error:
            raise rejected(source.name, error) from error
        ingest(source, imported=imported)
        for item in indexed.values():
            if item["raw"] in imported.partitions:
                item["partition"] = imported.partitions[item["raw"]]
    else:
        # Incomplete attempts never enter a snapshot. Re-verify all complete
        # records under their pinned teacher before requesting any missing task.
        shards = sorted(work.folder.glob("selfplay-*.partial"))
        for path in shards:
            recovered = path.with_suffix(".recovered")
            if complete_lines(path, recovered):
                stats = path.with_suffix(".stats")
                ingest(recovered, schedule.recipes, load(stats) if stats.exists() else None)
        # The normal path sends a start and count without materializing every index.
        missing = expected
        if indexed:
            missing = [i for i in expected if (schedule.run, "train", i) not in indexed]
        if teacher is None:
            raise ValueError("Missing self-play teacher")
        for path, stats in runtime.selfplay(work.folder, len(shards), missing, schedule, search, plan.spec, teacher):
            save_json(path.with_suffix(".stats"), stats)
            ingest(path, stats=stats)
        if len(indexed) != len(expected):
            raise ValueError("Incomplete scheduled iteration")
    missing_stats = sum(len(a["indices"]) for a in attempts if a["runtime"] is None)
    report = {"verifiedGames": len(indexed), "offline": bool(plan.retrain),
              "gamesMissingTelemetry": missing_stats, "attempts": attempts}
    if plan.retrain:
        report["imports"] = imported.inputs
        report["learnerEncoder"] = plan.spec["encoder"]
        print(f"Verified {len(indexed)} imported games for {plan.spec['encoder']}, "
              f"{sum(e['duplicates'] for e in imported.inputs)} duplicates removed", flush=True)
    return [indexed[k] for k in sorted(indexed)], report
