"""Freeze a replay window and report which declared sources can actually train."""

from collections import Counter, defaultdict
from dataclasses import dataclass

from artifacts import save_json
from options import Training
from run_store import Iteration, Store

FORMAT = "boards-dataset-v4"


def check_families(sources, weights):
    """An explicit family can name several revisions of the same saved game."""
    identities = {}
    for item in sources:
        label = item["family"]
        tree = item.get("tree", item.get("lineage") is not None)
        identity = ("tree", item["lineage"]) if tree else ("recipe", item["recipe"])
        if identities.setdefault(label, identity) != identity:
            raise ValueError(f"Family {label!r} identifies unrelated recipes. Give them distinct family IDs.")
    if unknown := weights.keys() - identities.keys():
        raise ValueError(f"Unknown weighted families {sorted(unknown)}")
    return sorted(identities)


def summarize(games):
    prefixes = defaultdict(Counter)
    events = Counter()
    for game in games:
        events.update(game["events"])
        for prefix, counts in game["prefixes"].items():
            prefixes[prefix].update(counts)
    for stats in prefixes.values():
        stats["visitCoverage"] = stats["visited"] / stats["legal"]
        stats["targetCoverage"] = stats["retained"] / stats["legal"]
        stats["prunedFraction"] = stats["prunedVisits"] / stats["visits"]
    return {
        "games": len(games), "setupDigests": len({x["setup"] for x in games}),
        "boardSeeds": len({x["boardSeed"] for x in games if x["boardSeed"] is not None}),
        "groups": len({x["group"] for x in games}),
        "encoders": dict(Counter(x["encoder"] for x in games if x["encoder"] is not None)),
        "starts": len({x["start"] for x in games}), "trajectories": len({x["trajectory"] for x in games}),
        "topologies": len({x["topology"] for x in games}), "prefixes": dict(prefixes),
        "events": dict(events), "endings": dict(Counter(x["ending"] for x in games)),
        "splits": dict(Counter(x["partition"] for x in games)),
        **{k: sum(x[k] for x in games) for k in ("decisions", "rows", "bytes", "featureBytes", "visits")},
    }


def coverage(catalog, fresh, window, options, offline):
    declared = catalog["sources"]
    weights = options.familyWeights
    labels = check_families([*declared, *fresh] if offline else declared, weights)
    families = {label: {"weight": weights.get(label, 1)} for label in labels}
    sources = {}

    def source(run, index, label, recipe):
        return sources.setdefault((run, index), dict(run=run, source=index, family=label, recipe=recipe,
                                                     fresh=0, train=0, valid=0))

    # Imported sources keep the producer's index. A declaration by the
    # destination alone does not imply that any of its games were imported.
    imported = {(g["family"], g["recipe"]) for g in fresh} if offline else set()
    for i, item in enumerate(declared):
        if (item["family"], item["recipe"]) not in imported:
            source(None if offline else fresh[0]["key"][0], i, item["family"], item["recipe"])
    grouped = defaultdict(list)
    for stage, games in (("fresh", fresh), ("window", window)):
        for g in games:
            if not offline:
                if g["source"] >= len(declared):
                    raise ValueError(f"Unknown source for game {g['key']}")
                expected = declared[g["source"]]
                if any(g[k] != expected[k] for k in ("family", "recipe", "keys")):
                    raise ValueError(f"Game {g['key']} disagrees with its declared source")
            row = source(g["key"][0], g["source"], g["family"], g["recipe"])
            if (row["family"], row["recipe"]) != (g["family"], g["recipe"]):
                raise ValueError("A producer changed the identity of a source")
            split = "fresh" if stage == "fresh" else g["partition"]
            if split != "empty":
                row[split] += 1
                grouped[g["family"], split].append(g)
    probabilities = options.distribution(label for label in families if grouped[label, "train"])
    for label, entry in families.items():
        for split in ("fresh", "train", "valid"):
            entry[split] = summarize(grouped[label, split])
        entry["probability"] = probabilities.get(label, 0)
    for row in sources.values():
        row["status"] = ("trainable" if row["train"] else "held-out" if row["valid"] else
                         "no retained rows" if row["fresh"] else "missing")
    return {
        "sources": list(sources.values()), "families": families, "alternatives": catalog["alternatives"],
        "sampleBy": options.sampleBy,
    }


@dataclass(frozen=True)
class Window:
    games: list
    fresh_rows: int
    history: dict
    coverage: dict


def snapshot(store: Store, work: Iteration, fresh, previous, options: Training, seed: int, *,
             catalog, initial_split, offline):
    prior = previous.get("splitHistory", initial_split)
    fresh, history = store.splits.assign(fresh, prior, seed, options.validation)
    # Neither split can evict the last game from the other. Offline snapshots stay intact.
    if offline:
        window = fresh
    else:
        games = previous.get("games", []) + fresh
        train = [item for item in games if item["partition"] == "train"]
        valid = [item for item in games if item["partition"] == "valid"]
        limit = max(1, round(options.windowGames * options.validation))
        window = train[-options.windowGames:] + valid[-limit:]
    report = coverage(catalog, fresh, window, options, offline)
    starts = {s: {g["start"] for g in window if g["tree"] and g["partition"] == s} for s in ("train", "valid")}
    overlap = sorted(starts["train"] & starts["valid"])
    if overlap:
        print(f"Warning: {len(overlap)} saved starting paths occur in both splits. Check their lineages.", flush=True)
    if not history["knownAncestry"]:
        print("Warning: prior exposure of warm-start weights to validation games is unknown.", flush=True)
    for row in report["sources"]:
        if row["status"] != "trainable":
            print(f"Source {row['source']} ({row['family']})   {row['status']}", flush=True)
    if report["alternatives"]:
        print(f"Alternatives declared for compatibility only   {len(report['alternatives'])}", flush=True)
    active = {item["raw"] for item in window if item["partition"] == "train"}
    rows = sum(item["rows"] for item in fresh if item["raw"] in active)
    save_json(work.dataset, {
        "format": FORMAT, "data": store.data_reference(work), "games": window, "splitHistory": history,
        "fresh": [{k: item[k] for k in ("raw", "features")} for item in fresh],
        "summary": summarize(fresh), "coverage": report,
        "sharedTreeStarts": overlap, "freshTrainingRows": rows,
    })
    return Window(window, rows, history, report)
