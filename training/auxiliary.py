"""Per-row training losses in fixed seat and pair order."""

import torch
import torch.nn.functional as F

from ports import HORIZONS
from score_distribution import bin_centers, histogram_losses

SHORT = HORIZONS.index("valueShort")


def huber(cfg, name, pred, target):
    return cfg[name] * F.huber_loss(pred, target, delta=cfg["huber"][name], reduction="none")


def future_position(pred, cells, graph, sizes, lookaheads):
    # Positive for this color, negative for any other stone, zero for empty.
    colors = torch.arange(1, pred.shape[2] + 1, device=cells.device)
    occupants = cells.unsqueeze(-1)
    signed = (occupants == colors).float() * 2 - (occupants != 0).float()
    error = (pred - signed).square().mean(dim=2)
    by_site = sum(h["weight"] * e for h, e in zip(lookaheads, error.unbind(1), strict=True))
    return torch.zeros_like(sizes).scatter_add_(0, graph, by_site) / sizes.sqrt()


def auxiliary_losses(batch, output, cfg, policy_divisor):
    aux = output.auxiliary
    losses = {}
    if (aux.utilities is None) != (batch.utilities is None):
        raise ValueError("Utility head and targets disagree")
    if aux.utilities is not None:
        if aux.utilities.shape != batch.utilities.shape:
            raise ValueError("Utility head and targets have different shapes")
        losses["utility"] = cfg["utility"] * (aux.utilities - batch.utilities).square().mean(-1)
    if aux.future_actions is not None:
        losses["futureActions"] = batch.future_action_loss(
            aux.future_actions, output.extras.shape[1], cfg["futureActions"]
        ) / policy_divisor
    if aux.future is not None:
        losses["futurePosition"] = future_position(aux.future, batch.future, batch.graph, batch.sizes,
                                                   cfg["futurePosition"])
    if aux.variance_time is not None:
        losses["varianceTime"] = huber(cfg, "varianceTime", aux.variance_time, batch.variance_time + 1e-5).mean(-1)
    if aux.short_error is not None:
        # A separate predictor learns the squared residual. The outcome head
        # itself should never be rewarded for making its errors predictable.
        prediction = aux.temporal[:, SHORT].detach().softmax(-1)
        residual = prediction - batch.temporal[:, SHORT]
        target = (residual[..., 0] - residual[..., 2]).square() + 1e-8
        losses["shortValueError"] = huber(cfg, "shortValueError", aux.short_error, target).mean(-1)
    if aux.scores is not None:
        losses.update(score_losses(aux.scores, batch, cfg))
    if losses:
        losses["auxiliaryLoss"] = sum(losses.values())
    return losses


def score_losses(pred, batch, cfg):
    losses = {}
    scored = batch.score_scale > 0
    if pred.temporal is not None:
        temporal = batch.temporal_scores
        valid = scored[:, None] * batch.has_temporal_scores
        errors = huber(cfg, "temporalScore", pred.temporal, temporal)
        losses["temporalScore"] = (valid[:, :, None] * errors).sum(1).mean(-1)
        if pred.short_error is not None:
            residual = pred.temporal[:, SHORT].detach() - temporal[:, SHORT]
            squared = residual.square() + 1e-4
            losses["shortScoreError"] = valid[:, SHORT] * huber(cfg, "shortScoreError", pred.short_error, squared).mean(-1)
    if pred.total_log_probs is not None:
        losses.update(histogram_losses(pred.total_log_probs, batch.scores, scored, "score",
                                       cfg["scorePDF"], cfg["scoreCDF"]))
    if pred.stdev is not None:
        probs = pred.total_log_probs.exp()
        centers = bin_centers(probs.shape[-1], device=probs.device, dtype=probs.dtype)
        mean = (probs * centers).sum(-1, keepdim=True)
        deviation = ((probs * (centers - mean).square()).sum(-1) + 0.001).sqrt()
        losses["scoreStdev"] = scored * huber(cfg, "scoreStdev", pred.stdev, deviation).mean(-1)
    return losses
