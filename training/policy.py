"""A shared policy over vertices and game-defined extra actions."""

from typing import NamedTuple

from torch import Tensor, nn
import torch.nn.functional as F

from layers import init_weights
from pooling import GlobalBias, GlobalPool


class Policy(NamedTuple):
    """One logit per vertex and one vector of extra logits per board."""
    sites: Tensor
    extras: Tensor


class Policies(NamedTuple):
    current: Policy
    future: tuple[Policy, ...] = ()
    soft: Policy | None = None
    soft_future: tuple[Policy, ...] = ()


class PolicyProjection(nn.Module):
    """Project all offsets together. Inference only uses the first policy."""

    def __init__(self, channels, heads, *, extras=None):
        super().__init__()
        self.ordinary = 1 + heads["futureActions"]
        self.soft = heads["softPolicy"]
        self.count = self.ordinary + int(self.soft) + heads["softFutureActions"]
        self.sites = nn.Linear(channels, self.count, bias=False)
        self.extras = None
        if extras is not None:
            self.extra_count = extras
            self.extras = nn.Linear(channels, extras * self.count, bias=False)
            init_weights(self.sites.weight, channels, 0.3)
            init_weights(self.extras.weight, channels, 0.3)

    def forward(self, local, board, *, supervised):
        count = self.count if supervised else 1
        sites = F.linear(local, self.sites.weight[:count])
        if self.extras is None:
            # Pointwise uses a fixed zero logit for its sole extra, Finish.
            extras = board.new_zeros((board.shape[0], count, 1))
        else:
            weights = self.extras.weight[:count * self.extra_count]
            extras = F.linear(board, weights).unflatten(-1, (count, self.extra_count))
        policies = tuple(Policy(s, e) for s, e in zip(sites.unbind(1), extras.unbind(1), strict=True))
        if not supervised:
            return Policies(policies[0])
        return Policies(policies[0], policies[1:self.ordinary],
                        policies[self.ordinary] if self.soft else None,
                        policies[self.ordinary + int(self.soft):])


class PolicyHead(nn.Module):
    """Use the same board summary to condition local choices and score extras."""

    def __init__(self, width, channels, extras, heads):
        super().__init__()
        # One projection computes both branches. The local bias is additive
        # with the board-dependent offset before the final ReLU.
        self.features = nn.Linear(width, 2 * channels)
        self.global_bias = GlobalBias(channels, channels)
        self.extra_hidden = nn.Linear(self.global_bias.summary_width, channels)

        # KataGo's ReLU initialization splits variance between the two
        # branches (0.8² + 0.6² = 1) and starts both kinds of logits small.
        gain = nn.init.calculate_gain("relu")
        init_weights(self.features.weight[:channels], width, 0.8 * gain)
        init_weights(self.features.weight[channels:], width, gain)
        nn.init.zeros_(self.features.bias)
        init_weights(self.global_bias.projection.weight, self.global_bias.summary_width, 0.6 * gain)
        init_weights(self.extra_hidden.weight, self.extra_hidden.in_features, gain)
        init_weights(self.extra_hidden.bias, self.extra_hidden.in_features, 0.2 * gain)
        self.projection = PolicyProjection(channels, heads, extras=extras)

    def forward(self, rows, pool: GlobalPool, *, supervised):
        local, features = self.features(rows).chunk(2, dim=-1)
        bias, summary = self.global_bias(features, pool)
        local = pool.vertices((local + bias).relu())
        board = self.extra_hidden(summary).relu()
        return self.projection(local, board, supervised=supervised)
