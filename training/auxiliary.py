"""Per-row training losses. Score targets always use fixed seat order."""

import torch
import torch.nn.functional as F

from ports import HORIZONS
from score_distribution import bin_centers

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
        losses.update(score_losses(aux.scores, batch.scores, batch.score_scale > 0,
                                   batch.temporal_scores, batch.has_temporal_scores, cfg))
    if losses:
        losses["auxiliaryLoss"] = sum(losses.values())
    return losses


def score_distribution(scores, bins):
    """Interpolate between half-point centers. The two end bins include the tails."""
    centers = bin_centers(bins, device=scores.device, dtype=scores.dtype)
    distance = centers - scores.unsqueeze(-1).clamp(centers[0], centers[-1])
    return centers, (1 - distance.abs()).relu(), (1 + distance).clamp(0, 1)


def score_losses(pred, scores, scored, temporal, has_temporal, cfg):
    losses = {}
    if pred.temporal is not None:
        valid = scored[:, None] * has_temporal
        errors = huber(cfg, "temporalScore", pred.temporal, temporal)
        losses["temporalScore"] = (valid[:, :, None] * errors).sum(1).mean(-1)
        if pred.short_error is not None:
            residual = pred.temporal[:, SHORT].detach() - temporal[:, SHORT]
            squared = residual.square() + 1e-4
            losses["shortScoreError"] = valid[:, SHORT] * huber(cfg, "shortScoreError", pred.short_error, squared).mean(-1)
    log_probs = pred.log_probs
    if log_probs is None:
        return losses

    centers, pdf, cdf = score_distribution(scores, log_probs.shape[-1])
    probs = log_probs.exp()
    if cfg["scorePDF"]:
        losses["scorePDF"] = cfg["scorePDF"] * scored * -(pdf * log_probs).sum(-1).mean(-1)
    if cfg["scoreCDF"]:
        losses["scoreCDF"] = cfg["scoreCDF"] * scored * (probs.cumsum(-1) - cdf).square().sum(-1).mean(-1)
    if pred.stdev is not None:
        mean = (probs * centers).sum(-1, keepdim=True)
        deviation = ((probs * (centers - mean).square()).sum(-1) + 0.001).sqrt()
        losses["scoreStdev"] = scored * huber(cfg, "scoreStdev", pred.stdev, deviation).mean(-1)
    return losses
