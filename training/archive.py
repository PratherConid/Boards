"""Check the complete committed history of a run without loading models or changing files."""

import argparse
import json
from collections import Counter
from pathlib import Path

from artifacts import digest, encoded, file_digest
from run_store import Store
from runtime import inside
from settings import compare, load
from splits import SplitLedger


def verify(path, key, kind):
    if not path.is_file() or file_digest(path) != key:
        raise ValueError(f"Missing or damaged {kind} at {path}")


def audit(store: Store):
    manifest, pointer = load(store.manifest), load(store.pointer)
    compare(pointer["runDigest"], digest(encoded(manifest)), "runDigest")
    store.verify_inputs(manifest["settings"])
    verify(store.initial, manifest["initialWeights"], "initial weights")
    counts = Counter(iterations=pointer["iteration"], games=0, features=0, matches=0)
    head = pointer["manifest"]
    history = manifest["initialSplit"]
    for number in range(pointer["iteration"], 0, -1):
        work = store.iteration(number)
        commit = work.verify(manifest["id"], head)
        head = commit["parent"]
        data = load(work.dataset)
        if number == pointer["iteration"]:
            history = data["splitHistory"]
        for game in data["fresh"]:
            key = game["raw"]
            verify(store.data / "games" / (key + ".jsonl"), key, "raw game (restore from a backup)")
            counts["games"] += 1
            if key := game["features"]:
                verify(store.data / "features" / (key + ".npz"), key, "derived features (rebuild from raw game)")
                counts["features"] += 1
        if commit["trained"]:
            for match in load(work.matches):
                name = match["path"]
                if Path(name).name != name:
                    raise ValueError("Invalid match record path")
                verify(work.folder / name, match["records"], "match records")
                counts["matches"] += 1
    if head is not None:
        raise ValueError("Unexpected parent of the first iteration")
    counts["groups"] = len(SplitLedger(store.data).read(history["head"]))
    return dict(counts)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("run", type=Path)
    try:
        print(json.dumps(audit(Store(inside(parser.parse_args().run))), indent=2))
    except (OSError, ValueError, KeyError) as error:
        parser.exit(1, f"Archive verification failed. {error}\n")
