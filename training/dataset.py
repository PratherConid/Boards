"""A data snapshot consists of immutable, content-addressed game shards."""

import math
from bisect import bisect_right
from collections import Counter, OrderedDict, defaultdict
from itertools import accumulate
from pathlib import Path

from artifacts import checked, digest, immutable
from examples import Game, pack_game, vertex_count
from native import verified
from options import Training
from run_store import Store


def import_shard(runner, path, root, learner, strategy, audit=None, teacher=None):
    for raw, game, decoded in verified(runner, path, learner, audit, teacher):
        origin = game["origin"]
        cache, size = None, 0
        if game["examples"]:
            features = pack_game(game, decoded)
            size = len(features)
            cache = immutable(root / "features", ".npz", features)
        yield {
            "key": [game["run"], game["split"], game["index"]],
            "raw": immutable(root / "games", ".jsonl", raw),
            "features": cache, "size": vertex_count(decoded["topology"]),
            "rows": len(game["examples"]), "decisions": len({row["node"] for row in game["examples"]}),
            "bytes": len(raw), "featureBytes": size,
            "family": origin["family"], "source": origin["source"], "recipe": origin["recipe"],
            "lineage": decoded["lineage"], "tree": "head" in origin, "keys": decoded["keys"],
            "setup": game["setupDigest"], "start": decoded["start"], "trajectory": decoded["trajectory"],
            "topology": decoded["topologyGroup"], "seed": game["seed"], "plan": game["plan"],
            "boardSeed": origin.get("generator", {}).get("program", {}).get("seed"),
            "encoder": game["encoder"],
            "phases": phase_counts(game["examples"]), "events": event_counts(game),
            "ending": game["result"]["kind"],
            "group": decoded["topologyGroup" if strategy == "topology" else "lineage"],
            "visits": sum(game["visits"]), "teachers": game["teachers"],
        }


def phase_counts(examples):
    phases = defaultdict(Counter)
    for row in examples:
        phase = phases[str(len(row["draft"]))]
        phase["rows"] += 1
        counts = [raw for _, raw, _ in row["policy"] if raw]
        visits = sum(counts)
        phase["visits"] += visits
        phase["inheritedVisits"] += row["inherited"]
        phase["legal"] += len(row["policy"])
        phase["visited"] += len(counts)
        phase["rawEntropySum"] -= sum(n / visits * math.log(n / visits) for n in counts)
        phase["prunedVisits"] += visits - sum(edge[2] for edge in row["policy"])
        phase["weight"] += row["weight"]
        if any(action == row["selected"] and adjusted == 0 for action, _, adjusted in row["policy"]):
            phase["prunedSelections"] += 1
    return dict(phases)


def event_counts(game):
    counts = Counter()
    labelled = {row["node"] for row in game["examples"]}
    previous_cheap = False
    for node, event in enumerate(game["events"]):
        if event["kind"] != "move":
            counts[event["kind"]] += 1
            continue
        decision = event["decision"]
        mode = decision["mode"]
        if mode == "search":
            mode = "full" if decision["full"] else "cheap"
            if decision["full"]:
                if node not in labelled:
                    counts["fullWithoutRows"] += 1
                if previous_cheap:
                    counts["fullAfterCheap"] += 1
                    counts["inheritedAfterCheap"] += decision["inherited"]
            previous_cheap = not decision["full"]
        counts[mode] += 1
    return dict(counts)


def feature_bytes(store: Store, runner: Path, item) -> bytes:
    key = item["features"]
    path = store.data / "features" / (key + ".npz")
    if not path.exists():
        raw = store.data / "games" / (item["raw"] + ".jsonl")
        checked(raw, item["raw"])
        (record,) = verified(runner, raw, store.manifest)
        data = pack_game(*record[1:])
        if digest(data) != key:
            raise ValueError(f"Rebuilt features disagree with {key}")
        immutable(path.parent, ".npz", data)
        return data
    return checked(path, key)


class Dataset:
    """Keep only an index and a bounded cache of recently used games in RAM."""

    def __init__(self, store: Store, runner: Path, items: list, options: Training):
        self.store, self.runner = store, runner
        self.cache = OrderedDict()
        self.capacity = options.cacheMiB << 20
        self.memory = 0
        self.raw = options.rawVisits
        self.train = defaultdict(list)
        self.valid = []
        for item in items:
            if not item["rows"]:
                continue
            if item["partition"] == "train":
                self.train[item["family"]].append(item)
            else:
                self.valid.append(item)
        distribution = options.distribution(self.train)
        self.families, self.weights = list(distribution), list(distribution.values())
        self.ends = {}
        if options.sampleBy == "decision":
            for family, games in self.train.items():
                self.ends[family] = list(accumulate(g["decisions"] for g in games))

    def get(self, item):
        key = item["features"]
        if key in self.cache:
            self.cache.move_to_end(key)
            return self.cache[key]
        game = Game(feature_bytes(self.store, self.runner, item), self.raw)
        if game.nbytes <= self.capacity:
            while self.memory + game.nbytes > self.capacity:
                self.memory -= self.cache.popitem(last=False)[1].nbytes
            self.cache[key] = game
            self.memory += game.nbytes
        return game

    def draw(self, rng):
        family = rng.choices(self.families, weights=self.weights)[0]
        games = self.train[family]
        if family in self.ends:
            ends = self.ends[family]
            k = rng.randrange(ends[-1])
            i = bisect_right(ends, k)
            item, index = games[i], k - (ends[i - 1] if i else 0)
        else:
            item = rng.choice(games)
            index = rng.randrange(item["decisions"])
        # A deferred draw must remain readable even if the window later evicts it.
        return {k: item[k] for k in ("raw", "features", "family", "recipe", "keys")} | {"index": index}

    def decision(self, draw):
        return list(self.get(draw).decision(draw["index"], draw["family"]))

    def _rows(self, items):
        for item in items:
            game = self.get(item)
            for i in range(game.count):
                yield from game.decision(i, item["family"])

    def validation(self):
        return self._rows(self.valid)

    def export_examples(self):
        """Use real data to check transport even with validation disabled."""
        return self._rows(self.valid or (item for games in self.train.values() for item in games))
