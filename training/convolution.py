"""Residual grid CNN. Rust supplies the vertex-to-cell map for each board."""

import torch
from torch import nn

from ports import grid_shape
from outputs import Predictions, temporal_head


class Residual(nn.Module):
    def __init__(self, conv, width, kernel):
        super().__init__()
        self.update = nn.Sequential(
            conv(width, width, kernel, padding=kernel // 2),
            nn.ReLU(),
            conv(width, width, kernel, padding=kernel // 2),
        )

    def forward(self, x):
        return (x + self.update(x)).relu()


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
        self.blocks = nn.Sequential(*(
            Residual(conv, width, cfg["kernelSize"]) for _ in range(cfg["layers"])
        ))
        self.policy = nn.Linear(width, 1)
        self.attention = nn.Linear(width, 1)
        self.extras = nn.Linear(width, len(outputs["extras"]))
        self.value_features = nn.Sequential(nn.Linear(2 * width, width), nn.ReLU())
        self.values = nn.Linear(width, len(outputs["values"]))
        self.ownership = nn.Linear(width, len(outputs["ownership"])) if cfg["auxiliary"] else None
        self.temporal = temporal_head(width, len(outputs["values"])) if cfg["temporal"] else None

    def project_inputs(self, nodes, context, slots, geometry):
        """Return the initial feature grid and the mask of real vertices."""
        batch = geometry.shape[0]
        valid = geometry[:, :, :1]
        # Slots already include the per-board offset. The same map gathers
        # output rows back into game order, including non-row-major Cleg IDs.
        x = nodes.new_zeros((batch * self.cells, nodes.shape[1])).index_copy(0, slots, nodes)
        x = torch.cat((x.reshape(batch, self.cells, -1), geometry), dim=2)
        x = x.transpose(1, 2).reshape(batch, x.shape[2], *self.spatial)
        h = self.conv_spatial(x)
        if self.linear_global is not None:
            # Project once per board. Only real vertices receive the global signal.
            offset = self.linear_global(context).unsqueeze(-1)
            h = h + (offset * valid.transpose(1, 2)).reshape_as(h)
        return h.relu(), valid

    def forward(self, nodes, context, slots, geometry, *, ownership=True, temporal=True):
        h, valid = self.project_inputs(nodes, context, slots, geometry)
        h = self.blocks(h).flatten(2).transpose(1, 2)
        vertices = h.flatten(0, 1).index_select(0, slots)

        # Holes transmit information inside the residual stack. Only real
        # vertices contribute to attention, pooling and supervision.
        holes = valid == 0
        weights = self.attention(h).masked_fill(holes, -torch.inf).softmax(dim=1)
        extras = self.extras((weights * h).sum(dim=1))
        mean = (h * valid).sum(dim=1) / valid.sum(dim=1)
        maximum = h.masked_fill(holes, -torch.inf).amax(dim=1)
        board = self.value_features(torch.cat((mean, maximum), dim=1))
        labels = self.ownership(vertices) if ownership and self.ownership is not None else None
        horizons = self.temporal(board) if temporal and self.temporal is not None else None
        return Predictions(self.policy(vertices).flatten(), extras, self.values(board).tanh(), labels, horizons)
