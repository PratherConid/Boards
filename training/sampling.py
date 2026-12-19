"""Persist the exact draw at a row-budget boundary, including across window eviction."""

import hashlib
import random
from collections import Counter
from fractions import Fraction

from artifacts import encoded
from options import Training


class Sampler:
    def __init__(self, seed):
        self.rng = random.Random(seed)
        self.carry = Fraction()
        self.pending = None
        self.exposure = Counter()

    def state(self):
        return {"rng": self.rng.getstate(), "credit": str(self.carry), "pending": self.pending,
                "exposure": dict(self.exposure)}

    def restore(self, state):
        self.rng.setstate(state["rng"])
        self.carry = Fraction(state["credit"])
        self.pending = state["pending"]
        self.exposure = Counter(state["exposure"])

    def training_sources(self):
        return [dict(family=family, recipe=recipe, keys=list(keys), decisions=n)
                for (family, recipe, keys), n in sorted(self.exposure.items())]


class Draws:
    """One fit. Stop on the first unaffordable decision without favoring shorter moves."""

    def __init__(self, sampler: Sampler, cfg: Training, fresh: int):
        self.sampler, self.cfg = sampler, cfg
        self.credit = sampler.carry + fresh * Fraction(str(cfg.samplesPerFresh))
        self.limit = int(self.credit)
        self.used = 0
        self.decisions = Counter()
        self.batches = Counter()
        self.trace = hashlib.sha256()
        self.deferred = 0
        self.unique = set()
        self.reason = "step limit"

    def generate(self, dataset):
        sampler = self.sampler
        for _ in range(self.cfg.steps):
            if self.used == self.limit or self.deferred:
                break
            batch = []
            count = 0
            for _ in range(self.cfg.batch):
                draw = sampler.pending or dataset.draw(sampler.rng)
                rows = dataset.decision(draw)
                if self.used + len(rows) > self.limit:
                    sampler.pending = draw
                    self.deferred = len(rows)
                    break
                sampler.pending = None
                key = (draw["raw"], draw["index"])
                self.trace.update(encoded(key))
                self.unique.add(key)
                self.decisions[draw["family"]] += 1
                sampler.exposure[draw["family"], draw["recipe"], tuple(draw["keys"])] += 1
                self.used += len(rows)
                count += 1
                batch.extend(rows)
                if self.used == self.limit:
                    break
            if batch:
                self.batches[count, len(batch)] += 1
                yield batch
        # Retain only fractional credit and the amount blocked by one whole
        # decision. Hitting the step limit cannot bank a backlog of old rows.
        sampler.carry = self.credit - (self.used if self.deferred else self.limit)
        if self.deferred:
            self.reason = "deferred decision"
        elif self.used == self.limit:
            self.reason = "row limit" if self.credit else "no fresh training rows"

    def report(self):
        return {
            "samples": self.used, "sampleLimit": self.limit, "unusedRows": self.limit - self.used,
            "carriedRows": float(self.sampler.carry), "deferredRows": self.deferred, "constraint": self.reason,
            "decisions": dict(self.decisions), "uniqueDecisions": len(self.unique), "trace": self.trace.hexdigest(),
            "batches": [{"decisions": n, "rows": rows, "count": count}
                        for (n, rows), count in sorted(self.batches.items())],
        }
