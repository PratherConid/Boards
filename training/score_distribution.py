"""Distributions of final point totals and pairwise margins."""

import torch
from torch import nn
import torch.nn.functional as F

from layers import init_weights
from reductions import masked_mean


def bin_centers(bins, *, device=None, dtype=torch.float32):
    """One point per bin, with zero halfway between the middle two bins."""
    return torch.arange(bins, device=device, dtype=dtype) - (bins - 1) / 2


class ScoreMoments:
    """Read point totals in the same units used to construct the targets."""

    def __init__(self, log_probs):
        self.probs = log_probs.exp()
        self.centers = bin_centers(log_probs.shape[-1], device=log_probs.device, dtype=log_probs.dtype)
        self.mean = (self.probs * self.centers).sum(-1)

    def stdev(self):
        squared = (self.centers - self.mean.unsqueeze(-1)).square()
        return ((self.probs * squared).sum(-1) + 0.001).sqrt()


def score_distribution(scores, bins):
    """Interpolate in points. The two outer bins absorb the tails."""
    centers = bin_centers(bins, device=scores.device, dtype=scores.dtype)
    distance = centers - scores.unsqueeze(-1).clamp(centers[0], centers[-1])
    return centers, (1 - distance.abs()).relu(), (1 + distance).clamp(0, 1)


def histogram_losses(log_probs, scores, scored, mask, prefix, pdf_weight, cdf_weight):
    """Average over seats for totals or over unordered pairs for margins."""
    if scores is None or scores.shape != log_probs.shape[:-1]:
        raise ValueError(f"{prefix} histogram and targets disagree")
    _, pdf, cdf = score_distribution(scores, log_probs.shape[-1])
    losses = {}
    if pdf_weight:
        losses[prefix + "PDF"] = pdf_weight * scored * masked_mean(-(pdf * log_probs).sum(-1), mask)
    if cdf_weight:
        error = log_probs.exp().cumsum(-1) - cdf
        losses[prefix + "CDF"] = cdf_weight * scored * masked_mean(error.square().sum(-1), mask)
    return losses


class ScoreMixture(nn.Module):
    """One mixture per target, sharing the same board and bin projections."""

    def __init__(self, width, targets, *, bins, channels, components):
        super().__init__()
        self.component_shape = (targets, components)
        self.context = nn.Linear(width, channels)
        self.offset = nn.Linear(1, channels, bias=False)
        # A constant bias for a component would cancel in its softmax over bins.
        self.logits = nn.Linear(channels, targets * components, bias=False)
        self.mix = nn.Linear(width, targets * components) if components > 1 else None
        self.register_buffer("offsets", bin_centers(bins)[:, None] * 0.05, persistent=False)

        # KataGo uses the board projection's fan-in for the score offset too.
        gain = nn.init.calculate_gain("relu")
        init_weights(self.context.weight, width, gain)
        init_weights(self.context.bias, width, gain)
        init_weights(self.offset.weight, width, gain)
        init_weights(self.logits.weight, channels, 0.5)
        if self.mix is not None:
            init_weights(self.mix.weight, width, 1.0)
            init_weights(self.mix.bias, width, 0.2)

    def forward(self, board, *, targets=None):
        # Compute the board and coordinate projections once each. Only
        # their sum depends on both the position and the bin.
        hidden = (self.context(board)[:, None, :] + self.offset(self.offsets)).relu()
        # Margins come first. A trained scalar head can serve point totals
        # without evaluating the per-seat mixtures during inference.
        count, components = self.component_shape
        if targets is not None:
            count = targets
        rows = count * components
        shape = (count, components)
        logits = F.linear(hidden, self.logits.weight[:rows]).transpose(1, 2).unflatten(1, shape)
        # [board, target, component, bin]. Normalize each component first.
        log_probs = logits.log_softmax(dim=-1)
        if self.mix is None:
            return log_probs.squeeze(2)
        weights = F.linear(board, self.mix.weight[:rows], self.mix.bias[:rows])
        log_weights = weights.unflatten(1, shape).log_softmax(dim=-1)
        return torch.logsumexp(log_probs + log_weights.unsqueeze(-1), dim=2)
