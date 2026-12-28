"""Shared supervised heads and the smaller set served to search."""

from typing import NamedTuple

import torch
from torch import Tensor, nn
import torch.nn.functional as F

from layers import projection
from ports import HORIZONS
from policy import Policies
from score_distribution import ScoreMixture, ScoreMoments


class ScorePredictions(NamedTuple):
    """Training-only predictions of individual seat scores."""
    temporal: Tensor | None
    stdev: Tensor | None
    short_error: Tensor | None


class Auxiliary(NamedTuple):
    utilities: Tensor | None
    future: Tensor | None
    ownership: Tensor | None
    temporal: Tensor | None
    variance_time: Tensor | None
    short_error: Tensor | None
    scores: ScorePredictions | None


class Predictions(NamedTuple):
    policies: Policies
    pairwise_ahead: Tensor | None
    margin_log_probs: Tensor | None
    total_log_probs: Tensor | None
    scalar_scores: Tensor | None
    auxiliary: Auxiliary | None

    @property
    def scores(self):
        """Final points for analysis and temporal targets, in seat order."""
        if self.scalar_scores is not None:
            return self.scalar_scores
        if self.total_log_probs is not None:
            return ScoreMoments(self.total_log_probs).mean
        return None

    def inference(self):
        """The same order as the output ports. Only training uses raw logits."""
        outputs = tuple(self.policies.current)
        if self.margin_log_probs is not None:
            outputs += (self.margin_log_probs.exp(),)
        if self.pairwise_ahead is not None:
            outputs += (self.pairwise_ahead.softmax(dim=-1),)
        scores = self.scores
        if scores is not None:
            outputs += (scores,)
        return outputs


class Positive(torch.autograd.Function):
    """KataGo's positive outputs keep a gradient even far below zero."""

    @staticmethod
    def forward(ctx, x, squared):
        ctx.save_for_backward(x)
        return F.softplus(x * 0.5).square() if squared else F.softplus(x)

    @staticmethod
    def backward(ctx, grad):
        x, = ctx.saved_tensors
        return grad * (0.05 + 0.95 * x.sigmoid()), None


def scaled_positive(layer, board, scales, name, *, squared=False):
    return None if layer is None else Positive.apply(layer(board), squared) * scales[name]


class ScoreHeads(nn.Module):
    def __init__(self, cfg, seats):
        super().__init__()
        width, heads = cfg["width"], cfg["heads"]
        self.scales = cfg["headScales"]
        self.temporal = projection(width, len(HORIZONS), seats) if heads["temporalScore"] else None
        self.stdev = nn.Linear(width, seats) if heads["scoreStdev"] else None
        self.short_error = nn.Linear(width, seats) if heads["shortScoreError"] else None

    def forward(self, board):
        return ScorePredictions(
            self.temporal(board) * self.scales["temporalScore"] if self.temporal is not None else None,
            scaled_positive(self.stdev, board, self.scales, "scoreStdev"),
            scaled_positive(self.short_error, board, self.scales, "shortScoreError", squared=True),
        )


class TrainingHeads(nn.Module):
    """Compute spatial labels in vertex order, independent of grid augmentation."""

    def __init__(self, cfg, outputs):
        super().__init__()
        width, heads = cfg["width"], cfg["heads"]
        self.scales = cfg["headScales"]
        pairs = len(outputs["pairwiseAhead"])
        self.utilities = (nn.Sequential(nn.Linear(width, len(outputs["utilities"])), nn.Tanh())
                          if heads["utility"] else None)
        self.ownership = nn.Linear(width, len(outputs["ownership"])) if cfg["ownershipHead"] else None
        self.future = None
        if heads["futurePlies"]:
            colors = outputs["occupancyColors"]
            # With two colors the second signed plane is the negative of the first.
            self.future = projection(width, len(heads["futurePlies"]), 1 if colors == 2 else colors)
        self.variance_time = nn.Linear(width, pairs) if heads["varianceTime"] else None
        self.short_error = nn.Linear(width, pairs) if heads["shortValueError"] else None
        use_scores = heads["temporalScore"] or heads["scoreStdev"]
        self.scores = ScoreHeads(cfg, len(outputs["scores"])) if use_scores else None

    def forward(self, board, vertices, ownership, temporal):
        return Auxiliary(
            self.utilities(board) if self.utilities is not None else None,
            self.future(vertices).tanh() if self.future is not None else None,
            self.ownership(vertices) if ownership and self.ownership is not None else None,
            temporal,
            scaled_positive(self.variance_time, board, self.scales, "varianceTime"),
            scaled_positive(self.short_error, board, self.scales, "shortValueError", squared=True),
            self.scores(board) if self.scores is not None else None,
        )


class BoardHeads(nn.Module):
    """Search uses pair outcomes and margins. Point totals support analysis."""

    def __init__(self, cfg, outputs, *, pooled_width=None):
        super().__init__()
        width = cfg["width"]
        pairs = len(outputs["pairwiseAhead"])
        scores = len(outputs["scores"])
        self.pairwise_ahead = projection(width, pairs, 3) if pairs else None
        self.temporal = projection(width, len(HORIZONS), pairs, 3) if cfg["heads"]["temporal"] else None
        self.margins = pairs if outputs["scoreBins"] else 0
        self.totals = scores if cfg["heads"]["scoreDistribution"] else 0
        self.distribution = None
        if self.totals or self.margins:
            self.distribution = ScoreMixture(width, self.margins + self.totals, bins=outputs["scoreBins"],
                                             channels=cfg["scoreChannels"], components=cfg["scoreComponents"])
        self.scalar_score = nn.Linear(width, scores) if cfg["heads"]["scalarScore"] else None
        if scores and not self.totals and self.scalar_score is None:
            raise ValueError("Per-seat scores require a distribution or a scalar head")
        self.board_features = None
        if pooled_width and (pairs or scores):
            self.board_features = nn.Sequential(nn.Linear(pooled_width, width), nn.ReLU())
        self.auxiliary = TrainingHeads(cfg, outputs)

    def forward(self, board, vertices, policies: Policies, sizes, *, supervised, ownership):
        if self.board_features is not None:
            board = self.board_features(board)
        ranks = self.pairwise_ahead(board) if self.pairwise_ahead is not None else None
        temporal = self.temporal(board) if supervised and self.temporal is not None else None
        margins = totals = None
        totals_needed = self.totals > 0 and (supervised or self.scalar_score is None)
        if self.margins or totals_needed:
            histograms = self.distribution(board, targets=None if totals_needed else self.margins)
            if self.margins:
                margins = histograms[:, :self.margins]
            if totals_needed:
                totals = histograms[:, self.margins:]
        # Only direct regression uses points per vertex. Bins are already in points.
        scalar = self.scalar_score(board) * sizes if self.scalar_score is not None else None
        aux = self.auxiliary(board, vertices, ownership, temporal) if supervised else None
        return Predictions(policies, ranks, margins, totals, scalar, aux)
