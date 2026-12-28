"""Mixed-size training batches, with sparse legal actions and per-decision loss."""

from dataclasses import dataclass
from math import log

import torch
import torch.nn.functional as F

from auxiliary import auxiliary_losses
from outputs import Predictions
from ports import HORIZONS
from score_distribution import histogram_losses


@dataclass(frozen=True)
class LossConfig:
    policy_log_factor: float
    ownership: float
    value_targets: str
    separate_value_weights: list[float]
    auxiliary_targets: dict | None
    score_margin_pdf: float
    score_margin_cdf: float


@dataclass(frozen=True)
class Objective:
    loss: torch.Tensor
    head_sums: dict[str, torch.Tensor]
    weights: torch.Tensor


def pairwise_loss(prediction, target, *, relative=False):
    """Average over unordered pairs. Temporal targets use KL divergence."""
    if prediction.shape != target.shape:
        raise ValueError(f"pairwiseAhead head {prediction.shape} and targets {target.shape} disagree")
    log_probs = prediction.log_softmax(dim=-1)
    terms = F.kl_div(log_probs, target, reduction="none") if relative else -target * log_probs
    return terms.sum(dim=-1).mean(dim=-1)


def action_log_probs(logits, boards, count):
    """Log softmax per board and policy column, without padding mixed-size boards."""
    index = boards[:, None].expand_as(logits)
    maxima = logits.new_full((count, logits.shape[1]), -torch.inf)
    maxima.scatter_reduce_(0, index, logits.detach(), "amax")
    centered = logits - maxima[boards]
    totals = torch.zeros_like(maxima).scatter_add_(0, index, centered.exp())
    return centered - totals.log()[boards]


class Batch:
    def __init__(self, inputs, labels):
        self.inputs = tuple(inputs.values())
        tensors = inputs | labels
        self.sizes = tensors["sizes"].flatten()
        self.count = self.sizes.numel()
        self.graph = tensors["graph"]
        self.legal = labels["legal"]
        self.sample = labels["sample"]
        self.target = labels["target"]
        self.weight = labels["weight"]
        self.pairwise_ahead = labels.get("pairwiseAhead")
        self.utilities = labels.get("utilities")
        self.scores = labels.get("scores")
        self.score_margins = labels.get("scoreMargins")
        self.score_scale = labels.get("scoreScale")
        self.temporal = labels.get("temporal")
        self.temporal_scores = labels.get("temporalScores")
        self.has_temporal_scores = labels.get("hasTemporalScores")
        self.variance_time = labels.get("varianceTime")
        self.future_actions = labels.get("futureActions")
        self.future = labels.get("futureOccupancy")
        self.owner = labels["owner"]

    def reduce(self, values, ids):
        return values.new_zeros(self.count).scatter_add(0, ids, values)

    def log_probs(self, output):
        sites, extras = output[:2]
        legal = torch.cat((sites, extras.flatten())).index_select(0, self.legal)
        return action_log_probs(legal[:, None], self.sample, self.count).squeeze(1)

    def future_action_loss(self, logits, extras, weights):
        # Future choices can be illegal now. Normalize over every vertex and
        # extra action of this board, independently at each future offset.
        owners = torch.arange(self.count, device=logits.device).repeat_interleave(extras)
        log_probs = action_log_probs(logits, torch.cat((self.graph, owners)), self.count)
        # The wire stores a one-based index per one-hot vector. Index zero
        # selects a constant zero, exactly the loss of an all-zero target.
        selected = F.pad(log_probs, (0, 0, 1, 0)).gather(0, self.future_actions)
        return -sum(w * p for w, p in zip(weights, selected.unbind(1), strict=True))

    def losses(self, output: Predictions, cfg: LossConfig, *, validation=False):
        aux = output.auxiliary
        if aux is None:
            raise ValueError("Supervised forward pass required for training losses")
        policy_divisor = log(cfg.policy_log_factor)
        policy = self.reduce(-self.target * self.log_probs(output), self.sample) / policy_divisor
        ownership = torch.zeros_like(policy)
        if aux.ownership is not None:
            loss = F.cross_entropy(aux.ownership, self.owner, reduction="none", ignore_index=-1)
            # Normalize by the cross-entropy of a uniform ownership prediction.
            ownership = self.reduce(loss, self.graph) / (self.sizes * log(aux.ownership.shape[-1]))
        losses = dict(policy=policy, ownership=ownership)
        if validation:
            legal_count = self.reduce(torch.ones_like(self.target), self.sample)
            losses["uniformPolicy"] = legal_count.log() / policy_divisor
        if (output.margin_log_probs is None) != (self.score_margins is None):
            raise ValueError("Score margin head and targets disagree")
        if output.margin_log_probs is not None:
            losses.update(histogram_losses(output.margin_log_probs, self.score_margins, self.score_scale > 0,
                                           "scoreMargin", cfg.score_margin_pdf, cfg.score_margin_cdf))
        if (output.scores is None) != (self.scores is None):
            raise ValueError("Score head and targets disagree")
        if output.scores is not None:
            if (output.scores.shape != self.scores.shape or self.score_scale is None
                    or self.score_scale.shape != self.sizes.shape):
                raise ValueError("Score head, targets and scales have incompatible shapes")
            errors = (output.scores - self.scores) * self.score_scale[:, None]
            losses["score"] = errors.square().sum(dim=-1)
        if (output.pairwise_ahead is None) != (self.pairwise_ahead is None):
            raise ValueError("pairwiseAhead head and targets disagree")
        if output.pairwise_ahead is not None:
            losses["pairwiseAhead"] = pairwise_loss(output.pairwise_ahead, self.pairwise_ahead)
        if aux.temporal is not None:
            errors = pairwise_loss(aux.temporal, self.temporal, relative=True)
            losses.update(zip(HORIZONS, errors.unbind(1), strict=True))
            if validation:
                targets = self.pairwise_ahead.unsqueeze(1).expand_as(aux.temporal)
                final = pairwise_loss(aux.temporal, targets)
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
            return pairwise_loss(output.pairwise_ahead, target)
        return losses["pairwiseAhead"]

    def objective(self, output: Predictions, cfg: LossConfig):
        losses = self.losses(output, cfg)
        combined = losses["policy"] + cfg.ownership * losses["ownership"]
        if output.pairwise_ahead is not None:
            losses["pairwiseAheadLoss"] = self.pairwise_objective(output, losses, cfg)
            combined = combined + losses["pairwiseAheadLoss"]
        for head in ("scoreMarginPDF", "scoreMarginCDF", "score", "auxiliaryLoss"):
            if head in losses:
                combined = combined + losses[head]
        weights = self.weight
        loss = (combined * weights).sum() / weights.sum()
        sums = {key: (v.detach() * weights).sum() for key, v in losses.items()}
        return Objective(loss, sums, weights)
