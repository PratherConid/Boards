"""Per-row training losses in fixed seat and pair order."""

import torch
import torch.nn.functional as F

from policy_loss import auxiliary_policy_losses
from ports import HORIZONS
from reductions import masked_mean, site_cross_entropy
from score_distribution import ScoreMoments

SHORT = HORIZONS.index("valueShort")


def huber(cfg, name, pred, target):
    return cfg[name] * F.huber_loss(pred, target, delta=cfg["huber"][name], reduction="none")


def future_position(pred, cells, mask, graph, sizes, lookaheads):
    error = site_cross_entropy(pred, cells, mask, graph)
    by_site = sum(h["weight"] * e for h, e in zip(lookaheads, error.unbind(1), strict=True))
    return torch.zeros_like(sizes).scatter_add_(0, graph, by_site) / sizes.sqrt()


def auxiliary_losses(batch, output, cfg, policy_divisor):
    aux = output.auxiliary
    losses = auxiliary_policy_losses(batch.policies, output.policies, cfg, policy_divisor)
    if (aux.utilities is None) != (batch.utilities is None):
        raise ValueError("Utility head and targets disagree")
    if aux.utilities is not None:
        if aux.utilities.shape != batch.utilities.shape:
            raise ValueError("Utility head and targets have different shapes")
        losses["utility"] = cfg["utility"] * masked_mean((aux.utilities - batch.utilities).square(), batch.utility_mask)
    if aux.future is not None:
        losses["futurePosition"] = future_position(aux.future, batch.future, batch.occupancy_mask, batch.graph, batch.sizes,
                                                   cfg["futurePosition"])
    if aux.variance_time is not None:
        errors = huber(cfg, "varianceTime", aux.variance_time, batch.variance_time + 1e-5)
        losses["varianceTime"] = masked_mean(errors, batch.pair_mask)
    if aux.short_error is not None:
        # A separate predictor learns the squared residual. The outcome head
        # itself should never be rewarded for making its errors predictable.
        prediction = aux.temporal[:, SHORT].detach().softmax(-1)
        residual = prediction - batch.temporal[:, SHORT]
        target = (residual[..., 0] - residual[..., 2]).square() + 1e-8
        losses["shortValueError"] = masked_mean(huber(cfg, "shortValueError", aux.short_error, target), batch.pair_mask)
    if aux.scores is not None:
        losses.update(score_losses(output, batch, cfg))
    if losses:
        losses["auxiliaryLoss"] = sum(losses.values())
    return losses


def score_losses(output, batch, cfg):
    pred = output.auxiliary.scores
    losses = {}
    scored = batch.score_scale > 0
    if pred.temporal is not None:
        temporal = batch.temporal_scores
        valid = scored[:, None] * batch.has_temporal_scores
        errors = huber(cfg, "temporalScore", pred.temporal, temporal)
        losses["temporalScore"] = masked_mean((valid[:, :, None] * errors).sum(1), batch.score_mask)
        if pred.short_error is not None:
            residual = pred.temporal[:, SHORT].detach() - temporal[:, SHORT]
            squared = residual.square() + 1e-4
            errors = huber(cfg, "shortScoreError", pred.short_error, squared)
            losses["shortScoreError"] = valid[:, SHORT] * masked_mean(errors, batch.score_mask)
    if pred.stdev is not None:
        deviation = ScoreMoments(output.total_log_probs).stdev()
        errors = huber(cfg, "scoreStdev", pred.stdev, deviation)
        losses["scoreStdev"] = scored * masked_mean(errors, batch.score_mask)
    return losses
