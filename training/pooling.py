"""Board reductions and broadcasts for dense grids and packed graphs."""

from abc import ABC, abstractmethod
from functools import cached_property

import torch
from torch import Tensor, nn


def sum_rows(rows: Tensor, index: Tensor, like: Tensor) -> Tensor:
    """One row per destination, including those with no incoming edges."""
    dest = rows.new_zeros((like.shape[0], rows.shape[1]))
    return dest.scatter_add(0, index[:, None].expand_as(rows), rows)


class GlobalPool(ABC):
    """One batch's vertex layout. The last axis always holds features."""

    def __init__(self, count: Tensor):
        self.count = count  # [boards, 1], excluding padding

    @abstractmethod
    def mean_max(self, rows: Tensor) -> tuple[Tensor, Tensor]:
        """Reduce each channel independently over the vertices of each board."""

    @abstractmethod
    def broadcast(self, context: Tensor) -> Tensor:
        """Map one vector per board back to its vertices."""

    def vertices(self, rows: Tensor) -> Tensor:
        """Restore game order. Packed graph rows already use that order."""
        return rows

    @cached_property
    def size_scale(self):
        return (self.count.sqrt() - 14) / 10

    def summary(self, rows):
        mean, maximum = self.mean_max(rows)
        return torch.cat((mean, mean * self.size_scale, maximum), dim=-1)


class GridPool(GlobalPool):
    """Dense [boards, cells, channels] rows. Holes can carry trunk features."""

    def __init__(self, valid, slots):
        super().__init__(valid.sum(dim=1))
        self.valid = valid  # [boards, cells, 1]
        self.holes = valid == 0
        self.slots = slots

    def vertices(self, rows):
        return rows.flatten(0, 1).index_select(0, self.slots)

    def mean_max(self, rows):
        mean = (rows * self.valid).sum(dim=1) / self.count
        maximum = rows.masked_fill(self.holes, -torch.inf).amax(dim=1)
        return mean, maximum

    def broadcast(self, context):
        return context.unsqueeze(1) * self.valid


class GraphPool(GlobalPool):
    """Packed [vertices, channels] rows in arbitrary vertex order."""

    def __init__(self, graph, sizes):
        super().__init__(sizes)
        self.graph = graph

    def mean(self, rows):
        return sum_rows(rows, self.graph, self.count) / self.count

    def mean_max(self, rows):
        mean = self.mean(rows)
        index = self.graph[:, None].expand_as(rows)
        maximum = torch.full_like(mean, -torch.inf).scatter_reduce(0, index, rows, "amax")
        return mean, maximum

    def broadcast(self, context):
        return context.index_select(0, self.graph)


class GlobalBias(nn.Module):
    """Project the board summary back to local channels and share it with any extra actions."""

    def __init__(self, pooled, local):
        super().__init__()
        self.summary_width = 3 * pooled
        self.projection = nn.Linear(self.summary_width, local, bias=False)

    def forward(self, features, pool: GlobalPool):
        summary = pool.summary(features.relu())
        return pool.broadcast(self.projection(summary)), summary
