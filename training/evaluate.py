"""Score a Boards match. The unit of uncertainty is a pair of reversed games."""

import argparse
import json
import math
from pathlib import Path
from statistics import mean, stdev


def scores(path: Path):
    results = {}
    with path.open(encoding="utf-8") as records:
        for line in records:
            game = json.loads(line)
            index = game["index"]
            if index in results or index < 0 or game["examples"]:
                raise ValueError("Expected unique paired match records")
            config = game["config"]
            label = config["game"]
            if "dimensions" in config:
                board = config["dimensions"]
                label += f" {board['width']}x{board['height']}"
            elif "size" in config:
                label += f" {config['size']}"
            winners = game["result"]["winners"]
            point = 0.5 if len(winners) != 1 else float(winners[0] == index % 2)
            results[index] = (label, point)
    if not results or len(results) % 2 or set(results) != set(range(len(results))):
        raise ValueError("The file must contain complete pairs starting at index 0")
    for index in range(0, len(results), 2):
        size, first = results[index]
        other, second = results[index + 1]
        if size != other:
            raise ValueError("An opening pair has two different board sizes")
        yield size, first, second


def summarize(group, pairs):
    games = [point for _, a, b in pairs for point in (a, b)]
    averages = [(a + b) / 2 for _, a, b in pairs]
    unit = "pair" if len(averages) == 1 else "pairs"
    line = (f"{group:<16} {len(averages):>5} {unit}   "
            f"{games.count(1)} W   {games.count(0)} L   {games.count(.5)} D   "
            f"score {mean(averages):.2%}")
    if len(averages) > 1:
        error = stdev(averages) / math.sqrt(len(averages))
        line += f"   paired SE {error:.2%}"
    print(line)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("matches", type=Path, help="JSON lines from boards-ai match --output")
    pairs = list(scores(parser.parse_args().matches))
    for board in sorted({row[0] for row in pairs}):
        summarize(board, [row for row in pairs if row[0] == board])
    summarize("Overall", pairs)


if __name__ == "__main__":
    main()
