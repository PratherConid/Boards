"""Mixed-size training batches, with sparse legal actions and per-decision loss."""

from dataclasses import dataclass

import numpy as np
import torch
import torch.nn.functional as F

from examples import Example
from ports import ordered


@dataclass(frozen=True)
class Objective:
    loss: torch.Tensor
    head_sums: torch.Tensor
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

    def losses(self, output):
        _, _, values, labels = output
        if values.shape != self.utility.shape:
            raise ValueError(f"Value head {values.shape} and targets {self.utility.shape} disagree")
        policy = self.reduce(-self.target * self.log_probs(output), self.sample)
        utility = (values - self.utility).square().mean(dim=1)
        ownership = torch.zeros_like(utility)
        if labels is not None:
            loss = F.cross_entropy(labels, self.owner, reduction="none", ignore_index=-1)
            ownership = self.reduce(loss, self.graph) / self.sizes
        return torch.stack((policy, utility, ownership), dim=1)

    def objective(self, output, auxiliary: float, teacher=None):
        losses = self.losses(output)
        weights = self.weight
        if teacher is not None:
            with torch.no_grad():
                prior = self.log_probs(teacher(*self.inputs))
                divergence = self.reduce(self.target * (self.target.clamp_min(1e-12).log() - prior), self.sample)
                weights = weights * (1 + divergence.clamp_min(0))
        loss = ((losses[:, 0] + losses[:, 1] + auxiliary * losses[:, 2]) * weights).sum() / weights.sum()
        return Objective(loss, (losses.detach() * weights[:, None]).sum(dim=0), weights)
