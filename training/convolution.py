"""Residual grid CNN. Rust supplies the vertex-to-cell map for each board."""

from functools import cached_property

import torch
from torch import nn

from ports import grid_shape
from outputs import Predictions, utility_head, value_head


def pooling_indices(layers, count):
    """Zero-based block at the midpoint of each equal interval. Ties go later."""
    return {(2 * i + 1) * layers // (2 * count) for i in range(count)}


class VertexMask:
    """Share one mask and vertex count across the trunk and heads of each batch."""

    def __init__(self, valid):
        self.valid = valid  # [boards, cells, 1]
        self.holes = valid == 0
        self.count = valid.sum(dim=1)

    @cached_property
    def size_scale(self):
        # KataGo's size feature uses the number of real points, even on a sparse 3D grid.
        return (self.count.sqrt() - 14) / 10

    def mean_max(self, rows):
        mean = (rows * self.valid).sum(dim=1) / self.count
        maximum = rows.masked_fill(self.holes, -torch.inf).amax(dim=1)
        return mean, maximum

    def broadcast(self, context, grid):
        return (context.unsqueeze(-1) * self.valid.transpose(1, 2)).reshape_as(grid)


class Residual(nn.Module):
    def __init__(self, conv, width, kernel, pooled):
        super().__init__()
        local = width - pooled
        self.first = conv(width, width, kernel, padding=kernel // 2)
        self.split = (local, pooled)
        self.projection = nn.Linear(3 * pooled, local, bias=False) if pooled else None
        self.second = conv(local, width, kernel, padding=kernel // 2)

    def forward(self, x, mask):
        h = self.first(x)
        if self.projection is not None:
            # One convolution produces both branches. Only the local channels
            # continue through the second convolution after the global update.
            h, features = h.split(self.split, dim=1)
            mean, maximum = mask.mean_max(features.relu().flatten(2).transpose(1, 2))
            summary = torch.cat((mean, mean * mask.size_scale, maximum), dim=1)
            h = h + mask.broadcast(self.projection(summary), h)
        return (x + self.second(h.relu())).relu()


class GridNetwork(nn.Module):
    def __init__(self, spec: dict):
        super().__init__()
        cfg, layout, grid = spec["network"], spec["layout"], spec["grid"]
        inputs, outputs = layout["inputs"], layout["outputs"]
        # Axis zero is contiguous in Rust and the last spatial axis in PyTorch.
        self.spatial = tuple(reversed(grid["sideLens"]))
        self.cells, geometry = grid_shape(grid)
        conv = nn.Conv2d if len(self.spatial) == 2 else nn.Conv3d
        width = cfg["width"]
        self.conv_spatial = conv(len(inputs["vertex"]) + geometry, width, 3, padding=1, bias=False)
        global_channels = len(inputs["global"])
        self.linear_global = nn.Linear(global_channels, width, bias=False) if global_channels else None
        pooled = pooling_indices(cfg["layers"], cfg["globalPoolingBlocks"])
        self.blocks = nn.ModuleList(
            Residual(conv, width, cfg["kernelSize"], cfg["globalPoolingChannels"] if i in pooled else 0)
            for i in range(cfg["layers"])
        )
        self.policy = nn.Linear(width, 1)
        self.attention = nn.Linear(width, 1)
        self.extras = nn.Linear(width, len(outputs["extras"]))
        self.value_features = nn.Sequential(nn.Linear(2 * width, width), nn.ReLU())
        self.values = value_head(width, outputs)
        self.utilities = utility_head(width, outputs)
        self.ownership = nn.Linear(width, len(outputs["ownership"])) if cfg["auxiliary"] else None
        self.temporal = value_head(width, outputs, temporal=True) if cfg["temporal"] else None

    def project_inputs(self, nodes, context, slots, geometry):
        """Return the initial feature grid and the mask of real vertices."""
        batch = geometry.shape[0]
        mask = VertexMask(geometry[:, :, :1])
        # Slots already include the per-board offset. The same map gathers
        # output rows back into game order, including non-row-major Cleg IDs.
        x = nodes.new_zeros((batch * self.cells, nodes.shape[1])).index_copy(0, slots, nodes)
        x = torch.cat((x.reshape(batch, self.cells, -1), geometry), dim=2)
        x = x.transpose(1, 2).reshape(batch, x.shape[2], *self.spatial)
        h = self.conv_spatial(x)
        if self.linear_global is not None:
            h = h + mask.broadcast(self.linear_global(context), h)
        return h.relu(), mask

    def forward(self, nodes, context, slots, geometry, *, ownership=True, temporal=True):
        h, mask = self.project_inputs(nodes, context, slots, geometry)
        for block in self.blocks:
            h = block(h, mask)
        h = h.flatten(2).transpose(1, 2)
        vertices = h.flatten(0, 1).index_select(0, slots)

        # Holes transmit information inside the residual stack. Only real
        # vertices contribute to attention, pooling and supervision.
        weights = self.attention(h).masked_fill(mask.holes, -torch.inf).softmax(dim=1)
        extras = self.extras((weights * h).sum(dim=1))
        board = self.value_features(torch.cat(mask.mean_max(h), dim=1))
        labels = self.ownership(vertices) if ownership and self.ownership is not None else None
        horizons = self.temporal(board) if temporal and self.temporal is not None else None
        utilities = self.utilities(board) if self.utilities is not None else None
        return Predictions(self.policy(vertices).flatten(), extras, self.values(board), labels, horizons, utilities)
