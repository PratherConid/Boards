"""Mixed-size training batches, with sparse legal actions and per-decision loss."""

from dataclasses import dataclass

import torch
import torch.nn.functional as F

from outputs import Predictions
from ports import HORIZONS


@dataclass(frozen=True)
class Objective:
    loss: torch.Tensor
    head_sums: dict[str, torch.Tensor]
    weights: torch.Tensor


def pairwise_loss(prediction, target):
    """Cross-entropy per board and horizon, averaged over unordered pairs."""
    if prediction.shape != target.shape:
        raise ValueError(f"pairwiseAhead head {prediction.shape} and targets {target.shape} disagree")
    return -(target * prediction.log_softmax(dim=-1)).sum(dim=-1).mean(dim=-1)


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
        self.temporal = labels.get("temporal")
        self.owner = labels["owner"]

    def reduce(self, values, ids):
        return values.new_zeros(self.count).scatter_add(0, ids, values)

    def log_probs(self, output):
        sites, extras = output[:2]
        legal = torch.cat((sites, extras.flatten())).index_select(0, self.legal)
        maxima = legal.new_full((self.count,), -torch.inf)
        maxima.scatter_reduce_(0, self.sample, legal.detach(), "amax")
        centered = legal - maxima[self.sample]
        normalizer = self.reduce(centered.exp(), self.sample).log()
        return centered - normalizer[self.sample]

    def losses(self, output: Predictions, *, compare_final=False):
        policy = self.reduce(-self.target * self.log_probs(output), self.sample)
        ownership = torch.zeros_like(policy)
        if output.ownership is not None:
            loss = F.cross_entropy(output.ownership, self.owner, reduction="none", ignore_index=-1)
            ownership = self.reduce(loss, self.graph) / self.sizes
        losses = dict(policy=policy, ownership=ownership)
        if (output.utilities is None) != (self.utilities is None):
            raise ValueError("Utility head and targets disagree")
        if output.utilities is not None:
            if output.utilities.shape != self.utilities.shape:
                raise ValueError("Utility head and targets have different shapes")
            losses["utility"] = (output.utilities - self.utilities).square().mean(dim=-1)
        if (output.pairwise_ahead is None) != (self.pairwise_ahead is None):
            raise ValueError("pairwiseAhead head and targets disagree")
        if output.pairwise_ahead is not None:
            losses["pairwiseAhead"] = pairwise_loss(output.pairwise_ahead, self.pairwise_ahead)
        if output.temporal is not None:
            errors = pairwise_loss(output.temporal, self.temporal)
            losses.update(zip(HORIZONS, errors.unbind(1), strict=True))
            if compare_final:
                targets = self.pairwise_ahead.unsqueeze(1).expand_as(output.temporal)
                final = pairwise_loss(output.temporal, targets)
                losses.update((name + "Final", err) for name, err in zip(HORIZONS, final.unbind(1), strict=True))
        return losses

    def pairwise_objective(self, output, losses, mode):
        if (mode == "separate") != (output.temporal is not None):
            raise ValueError("Value training mode and network heads disagree")
        if mode == "separate":
            return (losses["pairwiseAhead"] + sum(losses[h] for h in HORIZONS)) / (len(HORIZONS) + 1)
        if mode == "blend":
            target = (self.pairwise_ahead + self.temporal.sum(dim=1)) / (len(HORIZONS) + 1)
            return pairwise_loss(output.pairwise_ahead, target)
        return losses["pairwiseAhead"]

    def objective(self, output: Predictions, value_targets, ownership, reference=None):
        losses = self.losses(output)
        combined = losses["policy"] + ownership * losses["ownership"]
        if output.pairwise_ahead is not None:
            losses["pairwiseAheadLoss"] = self.pairwise_objective(output, losses, value_targets)
            combined = combined + losses["pairwiseAheadLoss"]
        if "utility" in losses:
            combined = combined + losses["utility"]
        weights = self.weight
        if reference is not None:
            with torch.no_grad():
                prior = self.log_probs(reference(*self.inputs))
                divergence = self.reduce(self.target * (self.target.clamp_min(1e-12).log() - prior), self.sample)
                weights = weights * (1 + divergence.clamp_min(0))
        loss = (combined * weights).sum() / weights.sum()
        sums = {key: (v.detach() * weights).sum() for key, v in losses.items()}
        return Objective(loss, sums, weights)
