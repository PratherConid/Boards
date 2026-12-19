"""Merge explicit offline inputs while preserving their original provenance."""

import json
from dataclasses import dataclass
from pathlib import Path

from artifacts import checked, digest, file_digest, staging
from data_window import FORMAT
from settings import load


def records(path: Path):
    if path.suffix.lower() == ".json":
        snapshot = load(path)
        if not isinstance(snapshot, dict) or snapshot.get("format") != FORMAT:
            raise ValueError("Expected a Boards dataset snapshot")
        for item in snapshot["games"]:
            key = item["raw"]
            raw = checked(path.parent / snapshot["data"] / "games" / (key + ".jsonl"), key)
            yield raw, item["partition"]
    else:
        with path.open("rb") as stream:
            for line in stream:
                yield line, None


@dataclass(frozen=True)
class Imported:
    partitions: dict
    inputs: list

    def source(self, offset: int):
        """Locate the file containing an invalid game in the merged replay stream."""
        for entry in self.inputs:
            if offset < entry["unique"]:
                return entry["path"]
            offset -= entry["unique"]
        return None


def restore_import(inputs, destination: Path) -> Imported:
    """Union exact task/digest pairs before replay. Input order never resolves a conflict."""
    partitions, seen, reports = {}, {}, []
    with staging(destination) as tmp, tmp.open("wb") as out:
        for entry in inputs:
            path = Path(entry["path"])
            if file_digest(path) != entry["digest"]:
                raise ValueError(f"Retraining source changed: {path}")
            start, count = len(seen), 0
            try:
                for raw, split in records(path):
                    line = raw.rstrip(b"\r\n") + b"\n"
                    record = json.loads(line)
                    task = (record["run"], record["split"], record["index"])
                    key = digest(line)
                    if split is not None and partitions.setdefault(key, split) != split:
                        raise ValueError(f"Conflicting partitions for {task}")
                    if task not in seen:
                        seen[task] = key
                        out.write(line)
                    elif seen[task] != key:
                        raise ValueError(f"Different records for task {task}")
                    count += 1
            except (OSError, ValueError, TypeError, KeyError) as error:
                raise ValueError(f"{path}, record {count + 1}: {error}") from error
            if not count:
                raise ValueError(f"No retraining games in {path}")
            added = len(seen) - start
            reports.append({"path": str(path), "unique": added, "duplicates": count - added})
    return Imported(partitions, reports)
