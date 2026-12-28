"""Residual grid CNN. Rust supplies the vertex-to-cell map for each board."""

import torch
from torch import nn

from outputs import BoardHeads
from policy import PolicyHead
from pooling import GlobalBias, GridPool
from ports import grid_shape


def pooling_indices(layers, count):
    """Zero-based block at the midpoint of each equal interval. Ties go later."""
    return {(2 * i + 1) * layers // (2 * count) for i in range(count)}


class Residual(nn.Module):
    def __init__(self, conv, width, kernel, pooled):
        super().__init__()
        local = width - pooled
        self.first = conv(width, width, kernel, padding=kernel // 2)
        self.split = (local, pooled)
        self.global_bias = GlobalBias(pooled, local) if pooled else None
        self.second = conv(local, width, kernel, padding=kernel // 2)

    def forward(self, x, pool: GridPool):
        h = self.first(x)
        if self.global_bias is not None:
            # One convolution produces both branches. Only the local channels
            # continue through the second convolution after the global update.
            h, features = h.split(self.split, dim=1)
            bias, _ = self.global_bias(features.flatten(2).transpose(1, 2), pool)
            h = h + bias.transpose(1, 2).reshape_as(h)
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
        self.policy = PolicyHead(width, cfg["policyChannels"], len(outputs["extras"]), cfg["heads"]["futureActions"])
        self.heads = BoardHeads(cfg, outputs, pooled_width=2 * width)

    def project_inputs(self, nodes, context, slots, geometry):
        """Return the initial feature grid and the mask of real vertices."""
        batch = geometry.shape[0]
        pool = GridPool(geometry[:, :, :1], slots)
        # Slots already include the per-board offset. The same map gathers
        # output rows back into game order, including non-row-major Cleg IDs.
        x = nodes.new_zeros((batch * self.cells, nodes.shape[1])).index_copy(0, slots, nodes)
        x = torch.cat((x.reshape(batch, self.cells, -1), geometry), dim=2)
        x = x.transpose(1, 2).reshape(batch, x.shape[2], *self.spatial)
        h = self.conv_spatial(x)
        if self.linear_global is not None:
            bias = pool.broadcast(self.linear_global(context))
            h = h + bias.transpose(1, 2).reshape_as(h)
        return h.relu(), pool

    def forward(self, nodes, context, slots, geometry, *, ownership=True, supervised=True):
        h, pool = self.project_inputs(nodes, context, slots, geometry)
        for block in self.blocks:
            h = block(h, pool)
        h = h.flatten(2).transpose(1, 2)
        # Pool on the grid, then restore the game's vertex order for every site output.
        policy = self.policy(h, pool, supervised=supervised)
        vertices = pool.vertices(h)
        board = torch.cat(pool.mean_max(h), dim=1) if self.heads.board_features is not None else None
        return self.heads(board, vertices, policy, pool.count,
                          supervised=supervised, ownership=ownership)
