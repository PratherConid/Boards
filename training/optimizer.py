"""One optimizer, averaging state and reproducible sampler across iterations."""

import hashlib
import random
from collections import Counter, defaultdict
from copy import deepcopy
from itertools import batched
from time import perf_counter

import numpy as np
import torch
from torch.optim.swa_utils import AveragedModel, get_ema_multi_avg_fn

from artifacts import encoded
from batches import Batch
from networks import Inference
from architectures import create_model
from orientation import augment
from options import Training


class Trainer:
    def __init__(self, spec: dict, options: Training, seed: int, device: str, initial=None):
        self.spec = spec
        self.options = cfg = options
        self.device = device
        self.extras = len(self.spec["layout"]["extras"])
        self.rng = random.Random(seed)
        self.seed = seed
        torch.manual_seed(seed)
        self.model = create_model(self.spec).to(device)
        if initial:
            self.model.load_state_dict(initial)
        self.optimizer = torch.optim.AdamW(self.model.parameters(), lr=cfg.learningRate)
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
            "sampler": self.rng.getstate(), "torch": torch.get_rng_state(),
            "cuda": torch.cuda.get_rng_state() if self.device == "cuda" else None,
            "steps": self.steps, "samples": self.samples,
        }

    def restore(self, state):
        self.model.load_state_dict(state["weights"])
        self.optimizer.load_state_dict(state["optimizer"])
        self.schedule.load_state_dict(state["schedule"])
        if self.average:
            self.average.load_state_dict(state["average"])
        self.rng.setstate(state["sampler"])
        torch.set_rng_state(state["torch"])
        if state["cuda"] is not None:
            torch.cuda.set_rng_state(state["cuda"])
        self.steps, self.samples = state["steps"], state["samples"]

    def candidate(self):
        return self.average.module if self.average else self.model

    def fit(self, dataset, fresh: int):
        cfg = self.options
        limit = int(fresh * cfg.samplesPerFresh)
        if limit <= 0:
            raise ValueError("No fresh training samples for this iteration")
        teacher = Inference(deepcopy(self.candidate())).eval() if cfg.surprise else None
        self.model.train()
        learning_rate = self.schedule.get_last_lr()[0]
        trace = hashlib.sha256()
        decisions = Counter()
        used = 0
        losses = []
        start = perf_counter()
        for _ in range(cfg.steps):
            rows = []
            for _ in range(cfg.batch):
                key, decision = dataset.sample(self.rng)
                if used + len(decision) > limit:
                    break
                trace.update(encoded(key))
                decisions[decision[0].family] += 1
                rows.extend(decision)
                used += len(decision)
            if not rows:
                break
            batch = Batch(rows, self.extras, self.device)
            if cfg.augmentGrid:
                batch.inputs = augment(batch.inputs, self.spec["grid"], self.seed, self.steps + len(losses))
            self.optimizer.zero_grad(set_to_none=True)
            output = self.model(*batch.inputs)
            loss = batch.objective(output, cfg.ownership, teacher)
            loss.backward()
            torch.nn.utils.clip_grad_norm_(self.model.parameters(), 2.0, error_if_nonfinite=True)
            self.optimizer.step()
            if self.average:
                self.average.update_parameters(self.model)
            losses.append(loss.detach())
            if used == limit:
                break
        if not losses:
            raise ValueError("Training sample cap cannot fit one decision")
        self.samples += used
        self.steps += len(losses)
        self.schedule.step()
        loss = torch.stack(losses).mean().item()
        return {
            "loss": loss, "steps": len(losses), "samples": used, "sampleLimit": limit,
            "decisions": dict(decisions), "seconds": perf_counter() - start,
            "learningRate": learning_rate, "trace": trace.hexdigest(),
        }

    @torch.inference_mode()
    def validate(self, dataset):
        model = self.candidate().eval()
        # Include each held-out decision once. Sum its conditional losses
        # with the same prefix weights used during optimization.
        totals = defaultdict(lambda: np.zeros(5))
        for rows in batched(dataset.validation(), self.options.batch):
            batch = Batch(rows, self.extras, self.device)
            losses = batch.losses(model(*batch.inputs)).cpu().numpy()
            for row, loss in zip(rows, losses):
                weight = float(row.row("weight"))
                observation = np.array([1, weight, *(loss * weight)])
                for key in ("overall", f"family.{row.family}", f"vertices.{row.size}", f"prefix.{row.row('phase')}"):
                    totals[key] += observation
        return {
            key: dict(rows=int(n), weight=w, policy=p / w, value=v / w, ownership=o / w)
            for key, (n, w, p, v, o) in sorted(totals.items())
        }
