"""Training-only distribution of each seat's final points."""

import torch
from torch import nn

from layers import init_weights


def bin_centers(bins, *, device=None, dtype=torch.float32):
    """One point per bin, with zero halfway between the middle two bins."""
    return torch.arange(bins, device=device, dtype=dtype) - (bins - 1) / 2


class ScoreMixture(nn.Module):
    """Predict each seat's score log probabilities with shared weights across bins."""

    def __init__(self, width, seats, *, radius, channels, components):
        super().__init__()
        self.component_shape = (seats, components)
        self.context = nn.Linear(width, channels)
        self.offset = nn.Linear(1, channels, bias=False)
        # A constant bias for a component would cancel in its softmax over bins.
        self.logits = nn.Linear(channels, seats * components, bias=False)
        self.mix = nn.Linear(width, seats * components) if components > 1 else None
        self.register_buffer("offsets", bin_centers(2 * radius)[:, None] * 0.05, persistent=False)

        # KataGo uses the board projection's fan-in for the score offset too.
        gain = nn.init.calculate_gain("relu")
        init_weights(self.context.weight, width, gain)
        init_weights(self.context.bias, width, gain)
        init_weights(self.offset.weight, width, gain)
        init_weights(self.logits.weight, channels, 0.5)
        if self.mix is not None:
            init_weights(self.mix.weight, width, 1.0)
            init_weights(self.mix.bias, width, 0.2)

    def forward(self, board):
        # Compute the board and coordinate projections once each. Only
        # their sum depends on both the position and the bin.
        hidden = (self.context(board)[:, None, :] + self.offset(self.offsets)).relu()
        logits = self.logits(hidden).transpose(1, 2).unflatten(1, self.component_shape)
        # [board, seat, component, bin]. Normalize each component first.
        log_probs = logits.log_softmax(dim=-1)
        if self.mix is None:
            return log_probs.squeeze(2)
        log_weights = self.mix(board).unflatten(1, self.component_shape).log_softmax(dim=-1)
        return torch.logsumexp(log_probs + log_weights.unsqueeze(-1), dim=2)
