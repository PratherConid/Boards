"""Measure the existing objective without changing gradients or the draw stream."""

from collections import defaultdict
from itertools import batched

import numpy as np
import torch

from batches import Batch, Objective
from options import CLIP_NORM


class FitMetrics:
    """Reduce detached tensors on device. Do not synchronize the GPU on every step."""

    def __init__(self):
        self.steps = 0
        self.totals = None
        self.peak = None
        self.weights = defaultdict(float)
        self.peak_bytes = 0

    def add(self, rows, batch: Batch, objective: Objective, norm):
        self.steps += 1
        loss = objective.loss.detach()
        weight = objective.weights.sum()
        scalars = torch.stack((weight, loss, loss * weight, norm, (norm > CLIP_NORM).to(norm.dtype)))
        values = torch.cat((scalars, objective.head_sums)).double()
        self.totals = values if self.totals is None else self.totals + values
        self.peak = norm if self.peak is None else torch.maximum(self.peak, norm)
        self.peak_bytes = max(self.peak_bytes, sum(t.nbytes for t in batch.inputs))
        indices = defaultdict(list)
        for i, row in enumerate(rows):
            indices[row.family].append(i)
        for family, ids in indices.items():
            self.weights[family] += objective.weights[ids].sum()

    def report(self):
        if not self.steps:
            return {"loss": None, "steps": 0}
        weight, step_sum, loss_sum, norm, clipped, *heads = self.totals.tolist()
        return {
            "steps": self.steps, "stepMeanLoss": step_sum / self.steps, "loss": loss_sum / weight,
            "effectiveWeight": weight, "headSums": dict(zip(("policy", "value", "ownership"), heads, strict=True)),
            "familyWeight": {key: value.item() for key, value in self.weights.items()},
            "gradientNorm": {"mean": norm / self.steps, "max": self.peak.item(),
                             "clipped": int(clipped), "clipFraction": clipped / self.steps},
            "peakInputBytes": self.peak_bytes,
        }


@torch.inference_mode()
def calibration(model, dataset, extras, device, batch_size):
    """First trainable prefix of each retained training game, before and after step one."""
    model.eval()
    totals = defaultdict(list)
    examples = (next(dataset.get(g).decision(0, label)) for label, games in dataset.train.items() for g in games)
    for rows in batched(examples, batch_size):
        batch = Batch(rows, extras, device)
        output = model(*batch.inputs)
        logp = batch.log_probs(output)
        entropy = batch.reduce(-logp.exp() * logp, batch.sample)
        counts = batch.reduce(torch.ones_like(logp), batch.sample)
        stats = torch.cat((output[2], batch.utility, (entropy / counts.log())[:, None]), dim=1).cpu().numpy()
        for row, stat in zip(rows, stats, strict=True):
            totals[row.size].append(stat)
    result = {}
    for size, rows in totals.items():
        values = np.array(rows, dtype=np.float64)
        predictions, targets = np.split(values[:, :-1], 2, axis=1)
        result[str(size)] = {
            "games": len(rows), "meanValue": predictions.mean(axis=0).tolist(),
            "meanTarget": targets.mean(axis=0).tolist(), "meanSquaredError": float(((predictions - targets)**2).mean()),
            "saturatedFraction": float((np.abs(predictions) > 0.95).mean()),
            "normalizedPolicyEntropy": float(values[:, -1].mean()),
        }
    return result


@torch.inference_mode()
def validation(model, dataset, extras, device, batch_size):
    """One observation per held-out row, with each complete decision worth one."""
    model.eval()
    totals = defaultdict(lambda: np.zeros(6))
    for rows in batched(dataset.validation(), batch_size):
        batch = Batch(rows, extras, device)
        losses = batch.losses(model(*batch.inputs)).cpu().numpy()
        for row, loss in zip(rows, losses, strict=True):
            weight = float(row.row("weight"))
            observation = np.array([1, weight, *(loss * weight), weight * np.log(len(row.actions))])
            for key in ("overall", f"family.{row.family}", f"vertices.{row.size}", f"prefix.{row.row('phase')}"):
                totals[key] += observation
    report = {}
    for key, row in sorted(totals.items()):
        n, w, p, v, o, u = row.tolist()
        report[key] = dict(rows=int(n), weight=w, policy=p / w, value=v / w, ownership=o / w, uniformPolicy=u / w)
    return report
