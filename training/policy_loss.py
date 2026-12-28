"""The current and later policies share one sparse legal-action format."""

from typing import NamedTuple

import torch
from torch import Tensor

from policy import Policies, Policy


class PolicyTarget(NamedTuple):
    """One offset, with only the legal actions of rows that reached it."""
    legal: Tensor
    sample: Tensor
    probabilities: Tensor
    count: int

    @classmethod
    def unpack(cls, labels, sizes, count):
        columns = (labels[name].split(sizes) for name in ("legal", "sample", "target"))
        return tuple(cls(*parts, count) for parts in zip(*columns, strict=True))

    def reduce(self, values):
        return values.new_zeros(self.count).scatter_add_(0, self.sample, values)

    def log_probs(self, policy: Policy):
        packed = torch.cat((policy.sites, policy.extras.flatten()))
        logits = packed.index_select(0, self.legal)
        maxima = logits.new_full((self.count,), -torch.inf)
        maxima.scatter_reduce_(0, self.sample, logits.detach(), "amax")
        centered = logits - maxima[self.sample]
        # Index before log so rows with no target never evaluate log(0).
        return centered - self.reduce(centered.exp())[self.sample].log()

    def loss(self, policy: Policy, *, soft=False):
        target = self.probabilities
        if soft:
            mass = (target + 1e-7) ** 0.25
            target = mass / self.reduce(mass)[self.sample]
        return self.reduce(-target * self.log_probs(policy))

    def uniform_loss(self):
        return self.reduce(torch.ones_like(self.probabilities)).log()


def auxiliary_policy_losses(targets, policies: Policies, cfg, divisor):
    losses = {}
    if policies.soft is not None:
        losses["softPolicy"] = targets[0].loss(policies.soft, soft=True) * (cfg["softPolicy"] / divisor)
    for name, heads, soft in (("futureActions", policies.future, False),
                              ("softFutureActions", policies.soft_future, True)):
        if heads:
            terms = (targets[k].loss(head, soft=soft) for k, head in enumerate(heads, 1))
            losses[name] = sum(w * term for w, term in zip(cfg[name], terms, strict=True)) / divisor
    return losses
