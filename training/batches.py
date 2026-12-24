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


def outcome_loss(prediction, target, categorical):
    """Return a loss per board and horizon, averaging over outcomes."""
    if prediction.shape != target.shape:
        raise ValueError(f"Value head {prediction.shape} and targets {target.shape} disagree")
    if categorical:
        # Temporal and blended targets are probability distributions.
        return -(target * prediction.log_softmax(dim=-1)).sum(dim=-1).mean(dim=-1)
    return (prediction - target).square().mean(dim=-1)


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
        self.outcomes = labels["outcomes"]
        self.utilities = labels.get("utilities")
        self.temporal = labels["temporal"]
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
        values, labels = output.values, output.ownership
        policy = self.reduce(-self.target * self.log_probs(output), self.sample)
        value = outcome_loss(values, self.outcomes, output.categorical)
        ownership = torch.zeros_like(value)
        if labels is not None:
            loss = F.cross_entropy(labels, self.owner, reduction="none", ignore_index=-1)
            ownership = self.reduce(loss, self.graph) / self.sizes
        losses = dict(policy=policy, value=value, ownership=ownership)
        if (output.utilities is None) != (self.utilities is None):
            raise ValueError("Utility head and targets disagree")
        if output.utilities is not None:
            # Always learn the actual terminal payoff, independently of how
            # the outcome distributions are blended across search horizons.
            losses["utility"] = outcome_loss(output.utilities, self.utilities, categorical=False)
        if output.temporal is not None:
            errors = outcome_loss(output.temporal, self.temporal, output.categorical)
            losses.update(zip(HORIZONS, errors.unbind(1), strict=True))
            if compare_final:
                targets = self.outcomes.unsqueeze(1).expand_as(output.temporal)
                final = outcome_loss(output.temporal, targets, output.categorical)
                losses.update((name + "Final", err) for name, err in zip(HORIZONS, final.unbind(1), strict=True))
        return losses

    def objective(self, output: Predictions, value_targets, ownership, reference=None):
        losses = self.losses(output)
        if (value_targets == "separate") != (output.temporal is not None):
            raise ValueError("Value training mode and network heads disagree")
        if value_targets == "separate":
            # Keep the total scale of value supervision constant across modes.
            value_loss = (losses["value"] + sum(losses[key] for key in HORIZONS)) / (len(HORIZONS) + 1)
        elif value_targets == "blend":
            target = (self.outcomes + self.temporal.sum(dim=1)) / (len(HORIZONS) + 1)
            value_loss = outcome_loss(output.values, target, output.categorical)
        else:
            value_loss = losses["value"]
        losses["valueLoss"] = value_loss
        weights = self.weight
        if reference is not None:
            with torch.no_grad():
                prior = self.log_probs(reference(*self.inputs))
                divergence = self.reduce(self.target * (self.target.clamp_min(1e-12).log() - prior), self.sample)
                weights = weights * (1 + divergence.clamp_min(0))
        combined = losses["policy"] + value_loss + ownership * losses["ownership"]
        if "utility" in losses:
            combined = combined + losses["utility"]
        loss = (combined * weights).sum() / weights.sum()
        sums = {key: (v.detach() * weights).sum() for key, v in losses.items()}
        return Objective(loss, sums, weights)
