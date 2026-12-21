"""Scalar values or categorical logits, with the same layout at every horizon."""

from math import prod
from typing import NamedTuple

from torch import Tensor, nn

from ports import HORIZONS


class Predictions(NamedTuple):
    sites: Tensor
    extras: Tensor
    values: Tensor
    ownership: Tensor | None = None
    temporal: Tensor | None = None

    @property
    def categorical(self):
        # Scalar heads are [board, value]. Only distributions have a class axis.
        return self.values.ndim == 3

    def outcomes(self):
        return self.values.softmax(dim=-1) if self.categorical else self.values


def value_head(width: int, outputs: dict, *, temporal=False):
    """One independent projection per value and optional time horizon."""
    shape = (len(HORIZONS),) if temporal else ()
    shape += (len(outputs["values"]),)
    classes = outputs.get("valueClasses")
    if classes:
        shape += (len(classes),)
    layers = [nn.Linear(width, prod(shape))]
    if not classes:
        layers.append(nn.Tanh())
    if len(shape) > 1:
        layers.append(nn.Unflatten(1, shape))
    return nn.Sequential(*layers)
