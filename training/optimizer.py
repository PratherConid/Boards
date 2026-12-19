"""One optimizer, averaging state and reproducible sampler across iterations."""

from copy import deepcopy
from time import perf_counter

import torch
from torch.optim.swa_utils import AveragedModel, get_ema_multi_avg_fn

from batches import Batch
from networks import Inference
from architectures import create_model
from orientation import augment
from metrics import FitMetrics, calibration, validation
from options import ADAMW, CLIP_NORM, Training
from sampling import Draws, Sampler


class Trainer:
    def __init__(self, spec: dict, options: Training, seed: int, device: str, initial=None):
        self.spec = spec
        self.options = cfg = options
        self.device = device
        self.extras = len(self.spec["layout"]["extras"])
        self.sampler = Sampler(seed)
        self.seed = seed
        torch.manual_seed(seed)
        self.model = create_model(self.spec).to(device)
        if initial:
            self.model.load_state_dict(initial)
        self.optimizer = torch.optim.AdamW(self.model.parameters(), lr=cfg.learningRate, **ADAMW)
        self.schedule = torch.optim.lr_scheduler.ExponentialLR(self.optimizer, gamma=cfg.decay)
        decay = cfg.averageDecay
        self.average = AveragedModel(self.model, multi_avg_fn=get_ema_multi_avg_fn(decay)) if decay else None
        self.steps = 0
        self.samples = 0

    def state(self):
        return {
            "weights": self.model.state_dict(),
            "optimizer": self.optimizer.state_dict(),
            "schedule": self.schedule.state_dict(),
            "average": self.average.state_dict() if self.average else None,
            "sampler": self.sampler.state(), "torch": torch.get_rng_state(),
            "cuda": torch.cuda.get_rng_state() if self.device == "cuda" else None,
            "steps": self.steps, "samples": self.samples,
        }

    def restore(self, state):
        self.model.load_state_dict(state["weights"])
        self.optimizer.load_state_dict(state["optimizer"])
        self.schedule.load_state_dict(state["schedule"])
        if self.average:
            self.average.load_state_dict(state["average"])
        self.sampler.restore(state["sampler"])
        torch.set_rng_state(state["torch"])
        if state["cuda"] is not None:
            torch.cuda.set_rng_state(state["cuda"])
        self.steps, self.samples = state["steps"], state["samples"]

    def candidate(self):
        return self.average.module if self.average else self.model

    def fit(self, dataset, fresh: int):
        cfg = self.options
        draws = Draws(self.sampler, cfg, fresh)
        stats = FitMetrics()
        learning_rate = self.schedule.get_last_lr()[0]
        teacher = None
        initial = {}
        start = perf_counter()
        for rows in draws.generate(dataset):
            if not stats.steps:
                if cfg.surprise:
                    teacher = Inference(deepcopy(self.candidate())).eval()
                if not self.steps:
                    initial["before"] = calibration(self.model, dataset, self.extras, self.device, cfg.batch)
            self.model.train()
            batch = Batch(rows, self.extras, self.device)
            if cfg.augmentGrid:
                batch.inputs = augment(batch.inputs, self.spec["grid"], self.seed, self.steps + stats.steps)
            self.optimizer.zero_grad(set_to_none=True)
            # When a warm start retains an inactive ownership head, leave its
            # gradient unset so AdamW also skips decoupled weight decay on it.
            output = self.model(*batch.inputs, auxiliary=cfg.ownership > 0)
            objective = batch.objective(output, cfg.ownership, teacher)
            objective.loss.backward()
            norm = torch.nn.utils.clip_grad_norm_(self.model.parameters(), CLIP_NORM, error_if_nonfinite=True)
            if not self.steps and not stats.steps:
                before = [p.detach().clone() for p in self.model.parameters()]
            self.optimizer.step()
            if self.average:
                self.average.update_parameters(self.model)
            stats.add(rows, batch, objective, norm)
            if not self.steps and stats.steps == 1:
                changes = [((p.detach() - old)**2).sum() for p, old in zip(self.model.parameters(), before, strict=True)]
                initial["updateNorm"] = torch.stack(changes).sum().sqrt().item()
                del before
                initial["after"] = calibration(self.model, dataset, self.extras, self.device, cfg.batch)
        self.samples += draws.used
        self.steps += stats.steps
        if stats.steps:
            self.schedule.step()
        return {
            **draws.report(), **stats.report(), "seconds": perf_counter() - start,
            "learningRate": learning_rate, "totalSteps": self.steps, "totalSamples": self.samples,
            "averagedSteps": int(self.average.n_averaged) if self.average else None,
            **({"initialCalibration": initial} if initial else {}),
        }

    def validate(self, dataset):
        return validation(self.candidate(), dataset, self.extras, self.device, self.options.batch)
