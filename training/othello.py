"""Othello features come from the Rust engine. Training never replays the rules."""

import json
import random
from collections import defaultdict
from pathlib import Path

import numpy as np
import torch
from torch import nn

ENCODER = "othello-v1"
FORMAT = "boards-pointwise-v1"


class Network(nn.Module):
    """Shared pointwise hidden layer, vertex policy and size-normalized value."""

    def __init__(self, width: int):
        super().__init__()
        self.hidden = nn.Linear(16, width)
        self.policy = nn.Linear(width, 1, bias=False)
        self.value = nn.Linear(width, 1, bias=False)
        self.value_bias = nn.Parameter(torch.zeros(()))

    def forward(self, x):
        h = self.hidden(x).relu()
        logits = self.policy(h).squeeze(-1)
        pooled = self.value(h).sum(dim=1).squeeze(-1) / x.shape[1] ** 0.5
        return logits, torch.tanh(pooled + self.value_bias)

    def export(self):
        return {
            "format": FORMAT,
            "encoder": ENCODER,
            "hidden": self.hidden.weight.tolist(),
            "bias": self.hidden.bias.tolist(),
            "policy": self.policy.weight[0].tolist(),
            "value": self.value.weight[0].tolist(),
            "valueBias": self.value_bias.item(),
        }

    @classmethod
    def load(cls, path: Path):
        data = json.loads(path.read_text(encoding="utf-8"))
        if data["format"] != FORMAT or data["encoder"] != ENCODER:
            raise ValueError("Expected an Othello pointwise checkpoint")
        net = cls(len(data["bias"]))
        net.load_state_dict({
            "hidden.weight": torch.tensor(data["hidden"]),
            "hidden.bias": torch.tensor(data["bias"]),
            "policy.weight": torch.tensor([data["policy"]]),
            "value.weight": torch.tensor([data["value"]]),
            "value_bias": torch.tensor(data["valueBias"]),
        })
        return net


def example(row, raw_visits: bool):
    x = np.asarray(row["features"], dtype=np.int8)
    if x.ndim != 2 or x.shape[1] != 16 or len(x) == 0:
        raise ValueError("Unexpected feature dimensions")
    legal = np.zeros(len(x), dtype=bool)
    policy = np.zeros(len(x), dtype=np.float32)
    for action, visits, target in row["policy"]:
        if not 0 <= action < len(x) or legal[action] or not 0 <= target <= visits:
            raise ValueError("Invalid policy target")
        legal[action] = True
        policy[action] = visits if raw_visits else target
    if policy.sum() == 0 or row["value"] not in (-1, 0, 1):
        raise ValueError("Missing policy or value target")
    return x, legal, policy / policy.sum(), np.float32(row["value"])


def load_games(paths: list[Path], seed: int, raw_visits: bool = False):
    # Split whole games before batching so that nearby plies stay together.
    games = []
    for path in paths:
        indexed = {}
        with path.open(encoding="utf-8") as records:
            for line in records:
                game = json.loads(line)
                if game["encoder"] != ENCODER:
                    raise ValueError("Incompatible feature encoder")
                if game["index"] in indexed:
                    raise ValueError("Duplicate game index")
                if game["examples"]:
                    indexed[game["index"]] = [example(row, raw_visits) for row in game["examples"]]
        # Files from multiple workers can arrive in any order.
        games.extend(indexed[i] for i in sorted(indexed))
    if len(games) < 2:
        raise ValueError("Need examples from at least two games")
    random.Random(seed).shuffle(games)
    split = max(1, len(games) // 10)
    return Dataset(games[split:]), Dataset(games[:split])


class Dataset:
    def __init__(self, games):
        # Bucket by vertex count. Rectangles and squares can share a batch.
        groups = defaultdict(list)
        for game in games:
            for row in game:
                groups[len(row[0])].append(row)
        self.tables = [
            tuple(torch.from_numpy(np.stack(column)) for column in zip(*rows))
            for rows in groups.values()
        ]
        self.size = sum(len(t[0]) for t in self.tables)

    def batches(self, size, train):
        chunks = []
        for table in self.tables:
            n = len(table[0])
            indices = torch.randperm(n) if train else torch.arange(n)
            chunks.extend((table, group) for group in indices.split(size))
        if train:
            random.shuffle(chunks)
        for table, indices in chunks:
            x, mask, policy, values = (t.index_select(0, indices) for t in table)
            yield x.float(), mask, policy, values
