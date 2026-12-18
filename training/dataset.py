"""A data snapshot consists of immutable, content-addressed game shards."""

from collections import Counter, OrderedDict, defaultdict
from pathlib import Path

from artifacts import checked, digest, encoded, immutable
from examples import Game, pack_game, vertex_count
from native import verified
from options import Training
from run_store import Store


def split_group(game, decoded, strategy):
    if strategy == "topology":
        return decoded["topologyGroup"]
    if "head" in game["origin"]:
        return game["origin"]["recipe"]
    # A new run UUID must not reshuffle games from the same scheduled experiment.
    return digest(encoded([game["origin"]["recipe"], game["seed"], game["split"], game["index"]]))


def import_shard(runner, path, root, learner, strategy, audit=None, teacher=None):
    for raw, game, decoded in verified(runner, path, learner, audit, teacher):
        cache = None
        if game["examples"]:
            cache = immutable(root / "features", ".npz", pack_game(game, decoded))
        yield {
            "key": [game["run"], game["split"], game["index"]],
            "raw": immutable(root / "games", ".jsonl", raw),
            "features": cache, "size": vertex_count(decoded["topology"]),
            "rows": len(game["examples"]), "bytes": len(raw),
            "family": game["origin"]["source"], "source": game["origin"]["source"],
            "recipe": game["origin"]["recipe"], "setup": game["setupDigest"],
            "topology": decoded["topologyGroup"], "seed": game["seed"], "plan": game["plan"],
            "phases": phase_counts(game["examples"]),
            "group": split_group(game, decoded, strategy),
            "visits": sum(game["visits"]), "teachers": game["teachers"],
        }


def phase_counts(examples):
    phases = defaultdict(Counter)
    for row in examples:
        phase = phases[str(len(row["draft"]))]
        phase["rows"] += 1
        phase["visits"] += sum(edge[1] for edge in row["policy"])
        phase["weight"] += row["weight"]
    return dict(phases)


def partition(items, previous, seed: int, fraction: float):
    """Freeze each new group's assignment, including across replay windows."""
    assignment = dict(previous)
    for item in items:
        if "partition" not in item or not item["rows"]:
            continue
        group, split = item["group"], item["partition"]
        if split not in ("train", "valid") or assignment.setdefault(group, split) != split:
            raise ValueError(
                f"Conflicting dataset partitions for group {group}. "
                "Use compatible snapshots or supply raw records for a fresh split."
            )
    groups = sorted({g["group"] for g in items if g["rows"]} - assignment.keys(),
                    key=lambda key: digest(encoded([seed, key])))
    if groups:
        valid = min(len(groups) - 1, max(1, round(len(groups) * fraction))) if fraction else 0
        if len(groups) == 1 and assignment:
            valid = int(int(digest(encoded([seed, groups[0]])), 16) / 2**256 < fraction)
        for i, key in enumerate(groups):
            assignment[key] = "valid" if i < valid else "train"
    return assignment


def summarize(items):
    groups = defaultdict(list)
    for row in items:
        groups[str(row["family"])].append(row)
    return {
        label: {
            "games": len(group), "setups": len({x["setup"] for x in group}),
            "topologies": len({x["topology"] for x in group}),
            "splits": dict(Counter(x["partition"] for x in group)),
            "phases": {
                phase: dict(sum((Counter(x["phases"].get(phase, {})) for x in group), Counter()))
                for phase in sorted({phase for game in group for phase in game["phases"]})
            },
            **{k: sum(x[k] for x in group) for k in ("rows", "bytes", "visits")},
        } for label, group in groups.items()
    }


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
        if not self.train:
            raise ValueError("No training decisions in the replay window")
        self.families = sorted(self.train)
        weights = options.familyWeights
        unknown = weights.keys() - {str(f) for f in self.families}
        if unknown:
            raise ValueError(f"No training examples for weighted families {sorted(unknown)}")
        self.weights = [weights.get(str(f), 1) for f in self.families]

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

    def sample(self, rng):
        family = rng.choices(self.families, weights=self.weights)[0]
        item = rng.choice(self.train[family])
        game = self.get(item)
        index = rng.randrange(game.count)
        return (item["raw"], index), list(game.decision(index, family))

    def validation(self):
        for item in self.valid:
            game = self.get(item)
            for i in range(game.count):
                yield from game.decision(i, item["family"])
