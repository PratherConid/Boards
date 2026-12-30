"""Accumulate detached neural diagnostics across batches on the device."""

import torch

from batches import Batch, Objective


class FitMetrics:
    """Reduce detached tensors on device. Do not synchronize the GPU on every step."""

    def __init__(self, parameter_count, clip_norm):
        self.parameter_count = parameter_count
        self.clip_norm = clip_norm
        self.reset()

    def reset(self):
        self.steps = 0
        self.samples = 0
        self.totals = None
        self.heads = ()
        self.peak = None
        self.peak_bytes = 0

    def add(self, batch: Batch, objective: Objective, norm):
        self.steps += 1
        loss = objective.loss.detach()
        self.samples += batch.count
        scalars = torch.stack((loss, loss * batch.count, norm, (norm > self.clip_norm).to(norm.dtype)))
        self.heads = tuple(objective.head_sums)
        values = torch.cat((scalars, torch.stack(tuple(objective.head_sums.values())))).double()
        self.totals = values if self.totals is None else self.totals + values
        self.peak = norm if self.peak is None else torch.maximum(self.peak, norm)
        self.peak_bytes = max(self.peak_bytes, sum(t.nbytes for t in batch.inputs))

    def report(self):
        if not self.steps:
            return {"loss": None, "steps": 0, "samples": 0}
        step_sum, loss_sum, norm, clipped, *heads = self.totals.tolist()
        return {
            "steps": self.steps, "stepMeanLoss": step_sum / self.steps, "loss": loss_sum / self.samples,
            "samples": self.samples, "headSums": dict(zip(self.heads, heads, strict=True)),
            "gradientNorm": {"mean": norm / self.steps, "max": self.peak.item(),
                             "parameters": self.parameter_count, "limit": self.clip_norm,
                             "clipped": int(clipped), "clipFraction": clipped / self.steps},
            "peakInputBytes": self.peak_bytes,
        }
