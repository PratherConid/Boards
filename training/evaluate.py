"""Summarize paired matches. A reversed pair is one statistical observation."""

import argparse
import json
import math
from collections import defaultdict
from dataclasses import dataclass
from pathlib import Path
from statistics import mean, stdev


@dataclass(frozen=True)
class Game:
    source: int
    candidate_seat: int
    point: float
    decisions: tuple[int, int]
    context: tuple

    @classmethod
    def read(cls, game, models):
        players = game["seatPlayers"]
        if sorted(players) != [0, 1] or game["examples"] or len(game["teachers"]) != 2:
            raise ValueError("Expected two match players with one seat each")
        if models is not None and tuple(t.get("model") for t in game["teachers"]) != models:
            raise ValueError(f"Match {game['index']} used a different model from the pinned matchup")
        opening, counts = [], [0, 0]
        for event in game["events"]:
            if "trace" in event and event["trace"]["decision"]["mode"] in ("search", "sample"):
                counts[players[event["rule"]["actor"]]] += 1
            elif not any(counts):
                opening.append(event)
        winners = game["result"]["winners"]
        point = 0.5 if len(winners) != 1 else float(players[winners[0]] == 0)
        context = (game["run"], game["seed"], game["split"], game["plan"], game["origin"],
                   game["setupDigest"], opening, game["teachers"])
        return cls(game["origin"]["source"], players.index(0), point, tuple(counts), context)


def scores(path: Path, models=None):
    games = {}
    with path.open(encoding="utf-8") as stream:
        for line in stream:
            game = json.loads(line)
            index = game["index"]
            if index in games or index < 0:
                raise ValueError("Expected unique match indices")
            games[index] = Game.read(game, models)
    if not games or len(games) % 2:
        raise ValueError("Expected complete game pairs")
    for i in sorted(games):
        if i ^ 1 not in games:
            raise ValueError(f"Missing partner for {i}")
        if i % 2:
            continue
        first, second = games[i], games[i + 1]
        if first.context != second.context or first.candidate_seat == second.candidate_seat:
            raise ValueError(f"Pair {i // 2} changed setup, opening or teacher")
        yield (second, first) if first.candidate_seat else (first, second)


def summarize(pairs):
    points, averages = [], []
    automatic = 0
    decisions = [0, 0]
    for first, second in pairs:
        counts = [a + b for a, b in zip(first.decisions, second.decisions, strict=True)]
        for i, count in enumerate(counts):
            decisions[i] += count
        empty = sum(not any(g.decisions) for g in (first, second))
        automatic += empty
        # A one-move finish can still compare both players across reversed seats.
        # Never score an automatic game or only the surviving half of a pair.
        if empty or not all(counts):
            continue
        points.extend((first.point, second.point))
        averages.append((first.point + second.point) / 2)
    n = len(averages)
    return {
        "scheduledPairs": len(pairs), "pairs": n, "excludedPairs": len(pairs) - n,
        "automaticGames": automatic, "decisions": decisions,
        "wins": points.count(1), "losses": points.count(0), "draws": points.count(0.5),
        "score": mean(averages) if n else None, "pairedSE": stdev(averages) / math.sqrt(n) if n > 1 else None,
        "bySeat": [mean(points[i::2]) if n else None for i in (0, 1)],
    }


def report(path, models=None):
    pairs = list(scores(path, models))
    by_source = defaultdict(list)
    for pair in pairs:
        by_source[str(pair[0].source)].append(pair)
    sources = {k: summarize(v) for k, v in by_source.items()}
    overall = summarize(pairs)
    # Also expose uncertainty conditional on the requested mix of sources.
    # A single pair in a stratum supplies no estimate of its variance.
    overall["fixedMixSE"] = None
    if not overall["excludedPairs"] and all(v["pairedSE"] is not None for v in sources.values()):
        overall["fixedMixSE"] = math.hypot(*(v["pairedSE"] * v["pairs"] / len(pairs) for v in sources.values()))
    return {"overall": overall, "sources": sources}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("matches", type=Path)
    print(json.dumps(report(parser.parse_args().matches), indent=2))
