"""Validated, immutable settings passed to individual training stages.

The field names here match the persisted JSON. The optimizer, collector and
promotion evaluator each receive only the section they consume.
"""

import math
from dataclasses import dataclass
from typing import Literal

ADAMW = {"betas": [0.9, 0.999], "eps": 1e-8, "weight_decay": 0.01}
CLIP_NORM = 2.0


def fields(data: dict, required=(), **defaults):
    if not isinstance(data, dict):
        raise ValueError("Expected an object in run settings")
    unknown = data.keys() - set(required) - defaults.keys()
    missing = set(required) - data.keys()
    if unknown or missing:
        raise ValueError(f"Unknown fields {sorted(unknown)}, missing fields {sorted(missing)}")
    return {**defaults, **data}


def positive(**fields_to_check):
    for key, value in fields_to_check.items():
        if type(value) is not int or value <= 0:
            raise ValueError(f"Expected a positive integer for {key}")


@dataclass(frozen=True)
class Search:
    teacherPolicy: Literal["fixed", "latest", "promoted"]
    initialGames: int
    games: int
    visits: int
    cheapProbability: float
    cheapVisits: int
    opening: int
    maxEvents: int

    def indices(self, iteration: int) -> range:
        """Task indices stay continuous across the switch and across retries."""
        if iteration == 1:
            return range(self.initialGames)
        start = self.initialGames + (iteration - 2) * self.games
        return range(start, start + self.games)

    def plan(self):
        return dict(visits=self.visits, opening=self.opening, cheapVisits=self.cheapVisits,
                    cheapProbability=self.cheapProbability, timeMs=None)


@dataclass(frozen=True)
class Training:
    steps: int
    batch: int
    windowGames: int
    samplesPerFresh: float
    learningRate: float
    decay: float
    averageDecay: float
    ownership: float
    surprise: bool
    validation: float
    splitBy: str
    sampleBy: Literal["game", "decision"]
    familyWeights: dict[str, float]
    cacheMiB: int
    rawVisits: bool
    augmentGrid: bool

    def distribution(self, active):
        """Normalize among families with trainable rows in this window."""
        weights = {name: self.familyWeights.get(name, 1) for name in sorted(active)}
        total = sum(weights.values())
        if not math.isfinite(total):
            raise ValueError("The total sampling weight must be finite")
        return {name: value / total for name, value in weights.items()}


@dataclass(frozen=True)
class Evaluation:
    pairs: int
    pairsBySource: list[int]
    reuseOpenings: bool
    visits: int
    ms: int | None
    opponents: dict[str, float]
    incumbent: float
    opening: int
    confidencePenalty: float
    bindings: dict[str, dict]
