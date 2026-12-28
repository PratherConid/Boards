"""Stateful PyTorch operations. The caller supplies one batch and one update at a time."""

from copy import deepcopy
from math import sqrt
from pathlib import Path

import torch
from torch.optim.swa_utils import AveragedModel, get_ema_multi_avg_fn

from architectures import create_model
from batches import LossConfig
from metrics import FitMetrics
from runtime import inside


def create_optimizer(model, kind, learning_rate, weight_decay, bias_decay):
    # Keep both groups in a stable order even when their rates are equal.
    params = {"weight": [], "bias": []}
    for name, parameter in model.named_parameters():
        role = name.rpartition(".")[2]
        if role not in params:
            raise ValueError(f"No decay group for parameter {name}")
        params[role].append(parameter)
    groups = [
        {"params": params["weight"], "weight_decay": weight_decay},
        {"params": params["bias"], "weight_decay": bias_decay},
    ]
    if kind == "sgd":
        return torch.optim.SGD(groups, lr=learning_rate, momentum=0.9)
    if kind == "adamw":
        return torch.optim.AdamW(groups, lr=learning_rate, betas=(0.9, 0.999), eps=1e-8)
    raise ValueError(f"Unknown optimizer {kind}")


def load(path):
    return torch.load(path, weights_only=True, map_location="cpu")


def save(path, state):
    # A stream gives the archive a stable internal name across staging files.
    with inside(Path(path)).open("wb") as stream:
        torch.save(state, stream)


class Learner:
    def __init__(self, *, spec, device, seed, optimizer, learning_rate, gradient_clip,
                 weight_decay, bias_decay, average_decay, loss):
        self.spec = spec
        self.device = device
        self.loss = LossConfig(**loss)
        torch.manual_seed(seed)
        self.model = create_model(spec).to(device)
        parameter_count = sum(p.numel() for p in self.model.parameters() if p.requires_grad)
        self.clip_norm = gradient_clip * sqrt(parameter_count)
        self.optimizer = create_optimizer(self.model, optimizer, learning_rate, weight_decay, bias_decay)
        self.average = (AveragedModel(self.model, multi_avg_fn=get_ema_multi_avg_fn(average_decay))
                        if average_decay else None)
        self.stats = FitMetrics(parameter_count, self.clip_norm)

    def apply_weights(self, weights):
        self.model.load_state_dict(weights)
        if self.average:
            self.average.module.load_state_dict(self.model.state_dict())

    @property
    def inference_model(self):
        """Validation, self-play and exports share the same network."""
        return self.average.module if self.average else self.model

    def save_state(self, path, model, metadata):
        # The predictor can open its part of the checkpoint directly. Keep
        # each tensor once, including the live weights when averaging is off.
        state = {"optimizer": self.optimizer.state_dict()}
        if self.average:
            state["live"] = self.model.state_dict()
            state["averagedSteps"] = self.average.n_averaged
        self.export(model, metadata)
        save(path, state)

    def restore(self, path, model):
        state = load(path)
        optimizer = state["optimizer"]
        for saved, current in zip(optimizer["param_groups"], self.optimizer.param_groups, strict=True):
            # PyTorch otherwise accepts a different optimizer's parameter groups until step().
            if self.optimizer.defaults.keys() - saved.keys():
                raise ValueError(f"Cannot restore {type(self.optimizer).__name__} from this checkpoint. "
                                 "Check settings.training.optimizer in run.json or use --warm-start to switch.")
            # Keep this invocation's decay overrides while restoring momentum or moments.
            saved["weight_decay"] = current["weight_decay"]
        self.optimizer.load_state_dict(optimizer)
        weights = load(model)["weights"]
        if self.average:
            self.model.load_state_dict(state["live"])
            self.average.module.load_state_dict(weights)
            self.average.n_averaged.copy_(state["averagedSteps"])
        else:
            self.model.load_state_dict(weights)

    def train_step(self, batch, lr):
        self.model.train()
        for group in self.optimizer.param_groups:
            group["lr"] = lr
        self.optimizer.zero_grad(set_to_none=True)
        # An inactive ownership head must receive neither gradients nor decay.
        output = self.model(*batch.inputs, ownership=self.loss.ownership > 0)
        objective = batch.objective(output, self.loss)
        objective.loss.backward()
        norm = torch.nn.utils.clip_grad_norm_(self.model.parameters(), self.clip_norm, error_if_nonfinite=True)
        self.optimizer.step()
        if self.average:
            self.average.update_parameters(self.model)
        self.stats.add(batch, objective, norm)

    def metrics(self, *, reset):
        report = self.stats.report()
        if reset:
            self.stats.reset()
        report["averagedSteps"] = int(self.average.n_averaged) if self.average else None
        return report

    @torch.inference_mode()
    def evaluate(self, batch):
        output = self.inference_model.eval()(*batch.inputs)
        losses = batch.losses(output, self.loss, validation=True)
        # Transfer all per-row validation losses together.
        rows = torch.stack(tuple(losses.values())).cpu().tolist()
        return dict(zip(losses, rows, strict=True))

    def export(self, path, metadata, inputs=None):
        model = self.inference_model
        if inputs is None:
            save(path, {**metadata, "spec": self.spec, "weights": model.state_dict()})
        else:
            from portable import export
            export(inside(Path(path)), deepcopy(model).cpu().eval(), self.spec, inputs, training=metadata)
