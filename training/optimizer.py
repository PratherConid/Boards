"""Stateful PyTorch operations. The caller supplies one batch and one update at a time."""

import hashlib
import io
from copy import deepcopy
from pathlib import Path

import torch
from torch.optim.swa_utils import AveragedModel, get_ema_multi_avg_fn

from architectures import create_model
from metrics import FitMetrics
from networks import Inference
from orientation import reorient
from runtime import inside

ADAMW = {"betas": [0.9, 0.999], "eps": 1e-8, "weight_decay": 0.01}
CLIP_NORM = 2.0
OPTIMIZER = {"kind": "AdamW", "group": "all parameters", "clipNorm": CLIP_NORM, **ADAMW}


def load(path, digest):
    data = Path(path).read_bytes()
    if hashlib.sha256(data).hexdigest() != digest:
        raise ValueError(f"Checkpoint changed at {path}")
    return torch.load(io.BytesIO(data), weights_only=True, map_location="cpu")


def save(path, state):
    # A stream gives the archive a stable internal name across staging files.
    with inside(Path(path)).open("wb") as stream:
        torch.save(state, stream)


class Learner:
    def __init__(self, spec, device, seed, learning_rate, average_decay):
        self.spec = spec
        self.device = device
        torch.manual_seed(seed)
        self.model = create_model(spec).to(device)
        self.optimizer = torch.optim.AdamW(self.model.parameters(), lr=learning_rate, **ADAMW)
        self.average = (AveragedModel(self.model, multi_avg_fn=get_ema_multi_avg_fn(average_decay))
                        if average_decay else None)
        self.reference = None
        self.stats = FitMetrics()

    def apply_weights(self, weights):
        self.model.load_state_dict(weights)
        if self.average:
            self.average.module.load_state_dict(self.model.state_dict())

    def save_state(self, path):
        save(path, {
            "weights": self.model.state_dict(), "optimizer": self.optimizer.state_dict(),
            "average": self.average.state_dict() if self.average else None,
            "torch": torch.get_rng_state(),
            "cuda": torch.cuda.get_rng_state() if self.device == "cuda" else None,
        })

    def restore(self, path, digest):
        state = load(path, digest)
        self.model.load_state_dict(state["weights"])
        self.optimizer.load_state_dict(state["optimizer"])
        if self.average:
            self.average.load_state_dict(state["average"])
        torch.set_rng_state(state["torch"])
        if self.device == "cuda":
            torch.cuda.set_rng_state(state["cuda"])

    def weights(self, name):
        if name == "live":
            return self.model
        if name == "averaged" and self.average:
            return self.average.module
        raise ValueError(f"Unavailable weights {name}")

    def freeze(self, weights):
        self.reference = Inference(deepcopy(self.weights(weights))).eval() if weights else None

    def train_step(self, batch, lr, ownership, value_targets, groups, orientation=None, measure=False):
        if orientation:
            grid = self.spec["grid"]
            sides = tuple(reversed(grid["sideLens"]))
            batch.inputs = reorient(batch.inputs, sides, grid["connPx"], **orientation)
        self.model.train()
        for group in self.optimizer.param_groups:
            group["lr"] = lr
        self.optimizer.zero_grad(set_to_none=True)
        # An inactive ownership head must receive neither gradients nor AdamW decay.
        output = self.model(*batch.inputs, ownership=ownership > 0)
        objective = batch.objective(output, value_targets, ownership, self.reference)
        objective.loss.backward()
        norm = torch.nn.utils.clip_grad_norm_(self.model.parameters(), CLIP_NORM, error_if_nonfinite=True)
        if measure:
            before = [p.detach().clone() for p in self.model.parameters()]
        self.optimizer.step()
        if self.average:
            self.average.update_parameters(self.model)
        self.stats.add(groups, batch, objective, norm, CLIP_NORM)
        if measure:
            delta = [((p.detach() - old)**2).sum() for p, old in zip(self.model.parameters(), before, strict=True)]
            return torch.stack(delta).sum().sqrt().item()

    def metrics(self):
        report = self.stats.report()
        self.stats = FitMetrics()
        report["averagedSteps"] = int(self.average.n_averaged) if self.average else None
        return report

    @torch.inference_mode()
    def evaluate(self, batch, weights):
        output = self.weights(weights).eval()(*batch.inputs)
        losses = batch.losses(output, compare_final=True)
        logp = batch.log_probs(output)
        entropy = batch.reduce(-logp.exp() * logp, batch.sample)
        counts = batch.reduce(torch.ones_like(logp), batch.sample)
        # Bring all diagnostics back in one device transfer per batch.
        fields = torch.stack([entropy / counts.log(), *losses.values()], dim=1)
        values = output.outcomes().flatten(1)
        width = values.shape[1]
        data = torch.cat((values, fields), dim=1).cpu()
        return {"values": data[:, :width].tolist(), "entropy": data[:, width].tolist(),
                "losses": dict(zip(losses, data[:, width + 1:].T.tolist(), strict=True))}

    def export(self, weights, path, metadata, inputs=None):
        model = self.weights(weights)
        if inputs is None:
            save(path, {**metadata, "spec": self.spec, "weights": model.state_dict()})
        else:
            from portable import export
            export(inside(Path(path)), deepcopy(model).cpu().eval(), self.spec, inputs, training=metadata)
