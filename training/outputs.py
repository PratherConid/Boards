"""The first three predictions form the inference contract. Other heads are local to learning."""

from typing import NamedTuple

from torch import Tensor, nn

from options import HORIZONS


class Predictions(NamedTuple):
    sites: Tensor
    extras: Tensor
    values: Tensor
    ownership: Tensor | None = None
    temporal: Tensor | None = None


def temporal_head(width: int, seats: int):
    """One independent projection per time horizon and value channel."""
    return nn.Sequential(nn.Linear(width, len(HORIZONS) * seats), nn.Tanh(),
                         nn.Unflatten(1, (len(HORIZONS), seats)))
