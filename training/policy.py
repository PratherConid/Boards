"""A shared policy over vertices and game-defined extra actions."""

from typing import NamedTuple

import torch
from torch import Tensor, nn

from layers import init_weights
from pooling import GlobalBias, GlobalPool


class Policy(NamedTuple):
    sites: Tensor
    extras: Tensor
    future: Tensor | None


class FutureActions(nn.Module):
    """One training-only projection per offset, sharing the current policy's features."""

    def __init__(self, channels, extras, count):
        super().__init__()
        self.count = count
        if count:
            self.sites = nn.Linear(channels, count, bias=False)
            self.extras = nn.Linear(channels, extras * count, bias=False)
            init_weights(self.sites.weight, channels, 0.3)
            init_weights(self.extras.weight, channels, 0.3)

    def forward(self, local, board, supervised):
        if not supervised or not self.count:
            return None
        # Same packed action order as the current policy, with K columns.
        return torch.cat((self.sites(local), self.extras(board).reshape(-1, self.count)))


class PolicyHead(nn.Module):
    """Use the same board summary to condition local choices and score extras."""

    def __init__(self, width, channels, extras, future_actions):
        super().__init__()
        # One projection computes both branches. The local bias is additive
        # with the board-dependent offset before the final ReLU.
        self.features = nn.Linear(width, 2 * channels)
        self.global_bias = GlobalBias(channels, channels)
        self.site = nn.Linear(channels, 1, bias=False)
        self.extra_hidden = nn.Linear(self.global_bias.summary_width, channels)
        self.extras = nn.Linear(channels, extras, bias=False)

        # KataGo's ReLU initialization splits variance between the two
        # branches (0.8² + 0.6² = 1) and starts both kinds of logits small.
        gain = nn.init.calculate_gain("relu")
        init_weights(self.features.weight[:channels], width, 0.8 * gain)
        init_weights(self.features.weight[channels:], width, gain)
        nn.init.zeros_(self.features.bias)
        init_weights(self.global_bias.projection.weight, self.global_bias.summary_width, 0.6 * gain)
        init_weights(self.extra_hidden.weight, self.extra_hidden.in_features, gain)
        init_weights(self.extra_hidden.bias, self.extra_hidden.in_features, 0.2 * gain)
        init_weights(self.site.weight, channels, 0.3)
        init_weights(self.extras.weight, channels, 0.3)
        self.future = FutureActions(channels, extras, future_actions)

    def forward(self, rows, pool: GlobalPool, *, supervised):
        local, features = self.features(rows).chunk(2, dim=-1)
        bias, summary = self.global_bias(features, pool)
        local = pool.vertices((local + bias).relu())
        board = self.extra_hidden(summary).relu()
        return Policy(self.site(local).squeeze(-1), self.extras(board), self.future(local, board, supervised))
