"""Compact derived feature cache. Each game stores its topology and labels once."""

import io
from itertools import groupby

import numpy as np

from options import HORIZONS


GAME_PHASES = ("early", "middle", "late")


def game_phases(events):
    """Thirds of the searched continuation. Center each decision in its interval."""
    nodes = [i for i, e in enumerate(events) if "trace" in e and e["trace"]["decision"]["mode"] == "search"]
    return {node: (2 * index + 1) * len(GAME_PHASES) // (2 * len(nodes)) for index, node in enumerate(nodes)}


def vertex_count(topology):
    return len(topology["slots"] if "slots" in topology else topology["degree"])


def pack_game(record: dict, decoded: dict) -> bytes:
    """Called only on Rust-verified rows in the original event order."""
    layout = decoded["contract"]["layout"]
    graph = decoded["topology"]
    vertices = vertex_count(graph)
    if "slots" in graph:
        topology = dict(
            slots=np.array(graph["slots"], np.int64),
            geometry=np.array(graph["geometry"], np.float32).reshape(graph["cells"], -1),
        )
    else:
        topology = dict(
            sources=np.array(graph["sources"], np.int64),
            targets=np.array(graph["targets"], np.int64),
            degree=np.array(graph["degree"], np.float32),
        )
    rows = record["examples"]
    features = decoded["features"]
    if len(rows) != len(features) or record["setupDigest"] != decoded["setupDigest"]:
        raise ValueError("Replayed observations do not align with the game")
    values = np.asarray(decoded["valueTargets"], dtype=np.float32)
    if values.shape != (len(rows), len(layout["values"])):
        raise ValueError("Value targets do not match the declared head")
    horizons = decoded["temporalTargets"]
    temporal = np.stack([horizons[key] for key in HORIZONS], axis=1, dtype=np.float32)
    if temporal.shape != (len(rows), len(HORIZONS), len(layout["values"])):
        raise ValueError("Temporal targets do not match the declared head")
    # IDs stay integral even though confidence-adjusted policy weights can be fractional.
    policy = np.array([entry for r in rows for entry in r["policy"]], np.int64)
    adjusted = np.array([e for weights in decoded["policyTargets"] for e in weights], np.float32)
    phases = game_phases(record["events"])
    decisions = [len(list(group)) for _, group in groupby(rows, key=lambda r: r["node"])]
    data = io.BytesIO()
    np.savez(
        data,
        nodes=np.array([f["nodes"] for f in features], np.float32).reshape(len(rows), vertices, -1),
        context=np.array([f["context"] for f in features], np.float32),
        **topology,
        values=values, temporal=temporal,
        owner=np.array(record["ownership"] or [-1] * vertices, np.int64),
        weight=np.array([r["weight"] for r in rows], np.float32),
        prefix=np.array([len(r["draft"]) for r in rows], np.int64),
        phase=np.array([phases[r["node"]] for r in rows], np.int8),
        decisions=np.cumsum([0, *decisions], dtype=np.int64),
        offsets=np.cumsum([0] + [len(r["policy"]) for r in rows], dtype=np.int64),
        actions=policy[:, 0],
        raw=policy[:, 1].astype(np.float32), pruned=adjusted[:, 0], lcb=adjusted[:, 1],
    )
    return data.getvalue()


class Game:
    def __init__(self, data: bytes, policy_target: str):
        with np.load(io.BytesIO(data), allow_pickle=False) as arrays:
            self.rows = dict(arrays)
        self.nbytes = sum(array.nbytes for array in self.rows.values())
        self.target = policy_target

    @property
    def count(self):
        return len(self.rows["decisions"]) - 1

    def decision(self, index: int, family: str):
        r = self.rows
        start, end = r["decisions"][index:index + 2]
        for i in range(start, end):
            lo, hi = r["offsets"][i:i + 2]
            weights = r[self.target][lo:hi]
            yield Example(self, i, family, r["actions"][lo:hi], weights / weights.sum())


class Example:
    def __init__(self, game, index, family, actions, probabilities):
        self.game = game
        self.index = index
        self.actions = actions
        self.probabilities = probabilities
        self.family = family
        self.size = vertex_count(game.rows)
        self.is_grid = "slots" in game.rows

    def row(self, key):
        return self.game.rows[key][self.index]

    def shared(self, key):
        return self.game.rows[key]
