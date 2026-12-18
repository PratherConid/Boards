"""Summarize paired matches. A reversed pair is one statistical observation."""

import argparse
import json
import math
from collections import defaultdict
from pathlib import Path
from statistics import mean, stdev


def opening(game):
    for event in game["events"]:
        if event["kind"] == "move" and event["decision"]["mode"] not in ("opening", "recorded", "forced"):
            break
        yield event


def scores(path: Path):
    results = {}
    for line in path.open(encoding="utf-8"):
        game = json.loads(line)
        index = game["index"]
        if index in results or index < 0 or game["examples"] or len(game["teachers"]) != 2:
            raise ValueError("Expected unique match games with two teacher assignments")
        family = game["origin"]["source"]
        winners = game["result"]["winners"]
        assignment = game["seatPlayers"]
        if sorted(assignment) != [0, 1]:
            raise ValueError("Expected reversed seat assignments")
        point = 0.5 if len(winners) != 1 else float(assignment[winners[0]] == 0)
        results[index] = (family, point, game["setupDigest"], list(opening(game)), game["teachers"], assignment[0])
    if not results or len(results) % 2:
        raise ValueError("Expected complete game pairs")
    for i in sorted(results):
        if i ^ 1 not in results:
            raise ValueError(f"Missing partner for {i}")
        if i % 2:
            continue
        first, second = results[i], results[i + 1]
        if first[0] != second[0] or first[2:-1] != second[2:-1] or first[-1] == second[-1]:
            raise ValueError(f"Pair {i // 2} changed setup, opening or teacher")
        if first[-1] != 0:
            first, second = second, first
        yield first[0], first[1], second[1]


def summarize(pairs):
    points = [point for _, a, b in pairs for point in (a, b)]
    averages = [(a + b) / 2 for _, a, b in pairs]
    return {
        "pairs": len(pairs), "wins": points.count(1), "losses": points.count(0), "draws": points.count(0.5),
        "score": mean(averages), "pairedSE": stdev(averages) / math.sqrt(len(pairs)) if len(pairs) > 1 else None,
        "bySeat": [mean(pair[i] for pair in pairs) for i in (1, 2)],
    }


def report(path):
    pairs = list(scores(path))
    families = defaultdict(list)
    for pair in pairs:
        families[pair[0]].append(pair)
    return {"overall": summarize(pairs), "families": {str(k): summarize(v) for k, v in families.items()}}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("matches", type=Path)
    print(json.dumps(report(parser.parse_args().matches), indent=2))
