"""Accumulate detached neural diagnostics across batches on the device."""

from collections import defaultdict

import torch

from batches import Batch, Objective


class FitMetrics:
    """Reduce detached tensors on device. Do not synchronize the GPU on every step."""

    def __init__(self):
        self.steps = 0
        self.totals = None
        self.heads = ()
        self.peak = None
        self.weights = defaultdict(float)
        self.peak_bytes = 0

    def add(self, groups, batch: Batch, objective: Objective, norm, clip_norm):
        self.steps += 1
        loss = objective.loss.detach()
        weight = objective.weights.sum()
        scalars = torch.stack((weight, loss, loss * weight, norm, (norm > clip_norm).to(norm.dtype)))
        self.heads = tuple(objective.head_sums)
        values = torch.cat((scalars, torch.stack(tuple(objective.head_sums.values())))).double()
        self.totals = values if self.totals is None else self.totals + values
        self.peak = norm if self.peak is None else torch.maximum(self.peak, norm)
        self.peak_bytes = max(self.peak_bytes, sum(t.nbytes for t in batch.inputs))
        for key, ids in groups.items():
            self.weights[key] += objective.weights[ids].sum()

    def report(self):
        if not self.steps:
            return {"loss": None, "steps": 0}
        weight, step_sum, loss_sum, norm, clipped, *heads = self.totals.tolist()
        return {
            "steps": self.steps, "stepMeanLoss": step_sum / self.steps, "loss": loss_sum / weight,
            "effectiveWeight": weight, "headSums": dict(zip(self.heads, heads, strict=True)),
            "groupWeights": {key: value.item() for key, value in self.weights.items()},
            "gradientNorm": {"mean": norm / self.steps, "max": self.peak.item(),
                             "clipped": int(clipped), "clipFraction": clipped / self.steps},
            "peakInputBytes": self.peak_bytes,
        }
