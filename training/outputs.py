"""Shared board predictions for graph, grid and pointwise networks."""

from math import prod
from typing import NamedTuple

from torch import Tensor, nn

from ports import HORIZONS


class Predictions(NamedTuple):
    sites: Tensor
    extras: Tensor
    pairwise_ahead: Tensor | None
    ownership: Tensor | None = None
    temporal: Tensor | None = None
    utilities: Tensor | None = None

    def inference(self):
        """The same order as the output ports. Only training uses raw logits."""
        outputs = (self.sites, self.extras)
        if self.pairwise_ahead is not None:
            outputs += (self.pairwise_ahead.softmax(dim=-1),)
        if self.utilities is not None:
            outputs += (self.utilities,)
        return outputs


class BoardHeads(nn.Module):
    """One ahead/tied/behind triple per pair, plus any direct utilities."""

    def __init__(self, width: int, outputs: dict, temporal: bool):
        super().__init__()
        pairs = len(outputs["pairwiseAhead"])
        seats = len(outputs["utilities"])
        self.needs_features = bool(pairs or seats)
        self.pairwise_ahead = pairwise_head(width, pairs) if pairs else None
        self.temporal = pairwise_head(width, pairs, temporal=True) if temporal and pairs else None
        self.utilities = nn.Sequential(nn.Linear(width, seats), nn.Tanh()) if seats else None

    def forward(self, board, sites, extras, *, temporal, ownership=None):
        ranks = self.pairwise_ahead(board) if self.pairwise_ahead is not None else None
        horizons = self.temporal(board) if temporal and self.temporal is not None else None
        utilities = self.utilities(board) if self.utilities is not None else None
        return Predictions(sites, extras, ranks, ownership, horizons, utilities)


def pairwise_head(width: int, pairs: int, *, temporal=False):
    shape = (len(HORIZONS), pairs, 3) if temporal else (pairs, 3)
    return nn.Sequential(nn.Linear(width, prod(shape)), nn.Unflatten(1, shape))
