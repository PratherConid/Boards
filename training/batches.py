"""Mixed-size training batches, with sparse legal actions and per-decision loss."""

from dataclasses import dataclass

import numpy as np
import torch
import torch.nn.functional as F

from examples import Example
from options import HORIZONS, Training
from outputs import Predictions
from ports import ordered


@dataclass(frozen=True)
class Objective:
    loss: torch.Tensor
    head_sums: dict[str, torch.Tensor]
    weights: torch.Tensor


class Batch:
    def __init__(self, rows: list[Example], extras: int, device: str):
        def tensor(array):
            return torch.from_numpy(array).to(device)

        def stack(key):
            return tensor(np.stack([x.row(key) for x in rows]))

        def concat(key):
            return tensor(np.concatenate([x.shared(key) for x in rows]))

        def index(key, offsets):
            return tensor(np.concatenate([x.shared(key) + base for x, base in zip(rows, offsets)]))

        sizes = np.array([x.size for x in rows], dtype=np.int64)
        bases = np.cumsum(sizes) - sizes
        self.count = len(rows)
        self.sizes = tensor(sizes.astype(np.float32))
        self.graph = tensor(np.repeat(np.arange(self.count, dtype=np.int64), sizes))
        nodes = tensor(np.concatenate([x.row("nodes") for x in rows]))
        context = stack("context")
        if rows[0].is_grid:
            geometry = tensor(np.stack([x.shared("geometry") for x in rows]))
            slots = index("slots", np.arange(self.count, dtype=np.int64) * geometry.shape[1])
            self.inputs = ordered(True, nodes=nodes, context=context, slots=slots, geometry=geometry)
        else:
            self.inputs = ordered(
                False, nodes=nodes, context=context, sources=index("sources", bases), targets=index("targets", bases),
                degree=concat("degree")[:, None], graph=self.graph, sizes=self.sizes[:, None],
            )
        # Flat policy output is [all vertices | all per-board extra slots].
        self.legal = tensor(np.concatenate([
            np.where(row.actions < row.size, bases[i] + row.actions,
                     sizes.sum() + i * extras + row.actions - row.size)
            for i, row in enumerate(rows)
        ]))
        self.sample = tensor(np.repeat(np.arange(self.count, dtype=np.int64), [len(r.actions) for r in rows]))
        self.target = tensor(np.concatenate([x.probabilities for x in rows]))
        self.weight = stack("weight")
        self.utility = stack("values")
        self.temporal = stack("temporal")
        self.owner = concat("owner")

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
        if values.shape != self.utility.shape:
            raise ValueError(f"Value head {values.shape} and targets {self.utility.shape} disagree")
        policy = self.reduce(-self.target * self.log_probs(output), self.sample)
        utility = (values - self.utility).square().mean(dim=1)
        ownership = torch.zeros_like(utility)
        if labels is not None:
            loss = F.cross_entropy(labels, self.owner, reduction="none", ignore_index=-1)
            ownership = self.reduce(loss, self.graph) / self.sizes
        losses = dict(policy=policy, value=utility, ownership=ownership)
        if output.temporal is not None:
            if output.temporal.shape != self.temporal.shape:
                raise ValueError("Temporal predictions and targets disagree")
            errors = (output.temporal - self.temporal).square().mean(dim=2)
            losses.update(zip(HORIZONS, errors.unbind(1), strict=True))
            if compare_final:
                final = (output.temporal - self.utility[:, None, :]).square().mean(dim=2)
                losses.update((name + "Final", err) for name, err in zip(HORIZONS, final.unbind(1), strict=True))
        return losses

    def objective(self, output: Predictions, options: Training, teacher=None):
        losses = self.losses(output)
        if (options.valueTargets == "separate") != (output.temporal is not None):
            raise ValueError("Value training mode and network heads disagree")
        if options.valueTargets == "separate":
            # Keep the total scale of value supervision constant across modes.
            value_loss = (losses["value"] + sum(losses[key] for key in HORIZONS)) / (len(HORIZONS) + 1)
        elif options.valueTargets == "blend":
            target = (self.utility + self.temporal.sum(dim=1)) / (len(HORIZONS) + 1)
            value_loss = (output.values - target).square().mean(dim=1)
        else:
            value_loss = losses["value"]
        losses["valueLoss"] = value_loss
        weights = self.weight
        if teacher is not None:
            with torch.no_grad():
                prior = self.log_probs(teacher(*self.inputs))
                divergence = self.reduce(self.target * (self.target.clamp_min(1e-12).log() - prior), self.sample)
                weights = weights * (1 + divergence.clamp_min(0))
        combined = losses["policy"] + value_loss + options.ownership * losses["ownership"]
        loss = (combined * weights).sum() / weights.sum()
        sums = {key: (v.detach() * weights).sum() for key, v in losses.items()}
        return Objective(loss, sums, weights)
