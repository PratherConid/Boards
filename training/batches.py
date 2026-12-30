"""Mixed-size training batches, with sparse legal actions and per-decision loss."""

from dataclasses import dataclass
from math import log

import torch
import torch.nn.functional as F

from auxiliary import auxiliary_losses
from outputs import Predictions
from policy_loss import PolicyTarget
from ports import HORIZONS
from reductions import masked_mean, site_cross_entropy
from score_distribution import histogram_losses


@dataclass(frozen=True)
class LossConfig:
    policy_log_factor: float
    policy_weight: float
    ownership: float
    value_targets: str
    separate_value_weights: list[float]
    auxiliary_targets: dict | None
    scalar_score_weight: float
    score_pdf: float
    score_cdf: float
    score_margin_pdf: float
    score_margin_cdf: float


@dataclass(frozen=True)
class Objective:
    loss: torch.Tensor
    head_sums: dict[str, torch.Tensor]
    weights: torch.Tensor


def pairwise_loss(prediction, target, mask, *, relative=False):
    """Average over unordered pairs. Temporal targets use KL divergence."""
    if prediction.shape != target.shape:
        raise ValueError(f"pairwiseAhead head {prediction.shape} and targets {target.shape} disagree")
    log_probs = prediction.log_softmax(dim=-1)
    terms = F.kl_div(log_probs, target, reduction="none") if relative else -target * log_probs
    return masked_mean(terms.sum(dim=-1), mask)


class Batch:
    def __init__(self, inputs, labels, policy_sizes):
        self.inputs = tuple(inputs.values())
        tensors = inputs | labels
        self.sizes = tensors["sizes"].flatten()
        self.count = self.sizes.numel()
        self.graph = tensors["graph"]
        self.policies = PolicyTarget.unpack(labels, policy_sizes, self.count)
        self.weight = labels["weight"]
        self.pair_mask = labels.get("pairMask")
        self.score_mask = labels.get("scoreMask")
        self.utility_mask = labels.get("utilityMask")
        self.ownership_mask = labels.get("ownershipMask")
        self.occupancy_mask = labels.get("occupancyMask")
        self.pairwise_ahead = labels.get("pairwiseAhead")
        self.utilities = labels.get("utilities")
        self.scores = labels.get("scores")
        self.score_margins = labels.get("scoreMargins")
        self.score_scale = labels.get("scoreScale")
        self.temporal = labels.get("temporal")
        self.temporal_scores = labels.get("temporalScores")
        self.has_temporal_scores = labels.get("hasTemporalScores")
        self.variance_time = labels.get("varianceTime")
        self.future = labels.get("futureOccupancy")
        self.owner = labels["owner"]

    def reduce(self, values, ids):
        return values.new_zeros(self.count).scatter_add(0, ids, values)

    def final_score_losses(self, output: Predictions, cfg: LossConfig):
        """Only scored games supervise the final point and margin predictions."""
        if (output.margin_log_probs is None) != (self.score_margins is None):
            raise ValueError("Score margin head and targets disagree")
        has_points = output.scalar_scores is not None or output.total_log_probs is not None
        if has_points != (self.scores is not None):
            raise ValueError("Score head and targets disagree")
        if not has_points and output.margin_log_probs is None:
            return {}
        if self.score_scale is None or self.score_scale.shape != self.sizes.shape:
            raise ValueError("Expected one score scale per board")
        scored = self.score_scale > 0
        losses = {}
        if output.margin_log_probs is not None:
            losses.update(histogram_losses(output.margin_log_probs, self.score_margins, scored, self.pair_mask,
                                           "scoreMargin", cfg.score_margin_pdf, cfg.score_margin_cdf))
        if output.total_log_probs is not None:
            losses.update(histogram_losses(output.total_log_probs, self.scores, scored, self.score_mask,
                                           "score", cfg.score_pdf, cfg.score_cdf))
        if output.scalar_scores is not None:
            if output.scalar_scores.shape != self.scores.shape:
                raise ValueError("Scalar score head and targets have different shapes")
            errors = (output.scalar_scores - self.scores) * self.score_scale[:, None]
            losses["score"] = cfg.scalar_score_weight * (errors.square() * self.score_mask).sum(dim=-1)
        return losses

    def losses(self, output: Predictions, cfg: LossConfig, *, validation=False):
        aux = output.auxiliary
        if aux is None:
            raise ValueError("Supervised forward pass required for training losses")
        policy_divisor = log(cfg.policy_log_factor)
        policy_scale = cfg.policy_weight / policy_divisor
        policy = self.policies[0].loss(output.policies.current) * policy_scale
        ownership = torch.zeros_like(policy)
        if aux.ownership is not None:
            loss = site_cross_entropy(aux.ownership, self.owner, self.ownership_mask, self.graph)
            # Normalize by the cross-entropy of a uniform ownership prediction.
            ownership = self.reduce(loss, self.graph) / (self.sizes * self.ownership_mask.sum(-1).log())
        losses = dict(policy=policy, ownership=ownership)
        if validation:
            losses["uniformPolicy"] = self.policies[0].uniform_loss() * policy_scale
        losses.update(self.final_score_losses(output, cfg))
        if (output.pairwise_ahead is None) != (self.pairwise_ahead is None):
            raise ValueError("pairwiseAhead head and targets disagree")
        if output.pairwise_ahead is not None:
            losses["pairwiseAhead"] = pairwise_loss(output.pairwise_ahead, self.pairwise_ahead, self.pair_mask)
        if aux.temporal is not None:
            errors = pairwise_loss(aux.temporal, self.temporal, self.pair_mask, relative=True)
            losses.update(zip(HORIZONS, errors.unbind(1), strict=True))
            if validation:
                targets = self.pairwise_ahead.unsqueeze(1).expand_as(aux.temporal)
                final = pairwise_loss(aux.temporal, targets, self.pair_mask)
                losses.update((name + "Final", err) for name, err in zip(HORIZONS, final.unbind(1), strict=True))
        losses.update(auxiliary_losses(self, output, cfg.auxiliary_targets, policy_divisor))
        return losses

    def pairwise_objective(self, output, losses, cfg):
        mode = cfg.value_targets
        if (mode == "separate") != (output.auxiliary.temporal is not None):
            raise ValueError("Value training mode and network heads disagree")
        if mode == "separate":
            names = ("pairwiseAhead", *HORIZONS)
            return sum(w * losses[h] for w, h in zip(cfg.separate_value_weights, names, strict=True))
        if mode == "blend":
            target = (self.pairwise_ahead + self.temporal.sum(dim=1)) / (len(HORIZONS) + 1)
            return pairwise_loss(output.pairwise_ahead, target, self.pair_mask)
        return losses["pairwiseAhead"]

    def objective(self, output: Predictions, cfg: LossConfig):
        losses = self.losses(output, cfg)
        combined = losses["policy"] + cfg.ownership * losses["ownership"]
        if output.pairwise_ahead is not None:
            losses["pairwiseAheadLoss"] = self.pairwise_objective(output, losses, cfg)
            combined = combined + losses["pairwiseAheadLoss"]
        for head in ("scoreMarginPDF", "scoreMarginCDF", "scorePDF", "scoreCDF", "score", "auxiliaryLoss"):
            if head in losses:
                combined = combined + losses[head]
        weights = self.weight
        loss = (combined * weights).sum() / weights.sum()
        sums = {key: (v.detach() * weights).sum() for key, v in losses.items()}
        return Objective(loss, sums, weights)
