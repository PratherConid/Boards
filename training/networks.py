"""The training and self-play networks. Each input batch is a disjoint union of boards."""

import torch
from torch import Tensor, nn


def sum_rows(rows: Tensor, index: Tensor, like: Tensor) -> Tensor:
    """One row for every destination, including those with no incoming edges."""
    dest = rows.new_zeros((like.shape[0], rows.shape[1]))
    return dest.scatter_add(0, index[:, None].expand_as(rows), rows)


class Pointwise(nn.Module):
    """Othello's original shared hidden layer and square-root value scaling."""

    def __init__(self, channels: int, width: int):
        super().__init__()
        self.hidden = nn.Linear(channels, width)
        self.policy = nn.Linear(width, 1, bias=False)
        self.value = nn.Linear(width, 1, bias=False)
        self.value_bias = nn.Parameter(torch.zeros(()))

    def forward(self, nodes, context, sources, targets, degree, graph, sizes, auxiliary=True):
        h = self.hidden(nodes).relu()
        pooled = sum_rows(self.value(h), graph, sizes) / sizes.sqrt()
        return self.policy(h).flatten(), sizes * 0, (pooled + self.value_bias).tanh(), None


def pool(rows, graph, sizes):
    return sum_rows(rows, graph, sizes) / sizes


class MessageBlock(nn.Module):
    def __init__(self, width: int):
        super().__init__()
        self.update = nn.Sequential(
            nn.Linear(3 * width + 1, width),
            nn.ReLU(),
            nn.Linear(width, width),
            nn.LayerNorm(width),
        )

    def forward(self, h, sources, targets, degree, graph, sizes):
        messages = sum_rows(h.index_select(0, sources), targets, h)
        neighbors = messages / degree.clamp_min(1)
        board = pool(h, graph, sizes).index_select(0, graph)
        update = self.update(torch.cat((h, neighbors, degree, board), dim=1))
        return (h + update).relu()


class GraphNetwork(nn.Module):
    """The auxiliary head only participates in training."""

    def __init__(self, layout: dict, width: int, layers: int, auxiliary: bool):
        super().__init__()
        self.input = nn.Linear(len(layout["vertex"]) + len(layout["global"]), width)
        self.blocks = nn.ModuleList(MessageBlock(width) for _ in range(layers))
        self.policy = nn.Linear(width, 1)
        self.extras = nn.Linear(width, len(layout["extras"]))
        self.values = nn.Linear(width, len(layout["values"]))
        self.ownership = nn.Linear(width, len(layout["ownership"])) if auxiliary else None

    def forward(self, nodes, context, sources, targets, degree, graph, sizes, auxiliary=True):
        x = torch.cat((nodes, context.index_select(0, graph)), dim=1)
        h = self.input(x).relu()
        for block in self.blocks:
            h = block(h, sources, targets, degree, graph, sizes)
        board = pool(h, graph, sizes)
        labels = self.ownership(h) if auxiliary and self.ownership is not None else None
        return self.policy(h).flatten(), self.extras(board), self.values(board).tanh(), labels


def create_model(spec: dict) -> nn.Module:
    layout, network = spec["layout"], spec["network"]
    width = network["width"]
    if network["kind"] == "pointwise-v1":
        if len(layout["extras"]) != 1 or len(layout["values"]) != 1:
            raise ValueError("Pointwise needs one Finish slot and one value")
        return Pointwise(len(layout["vertex"]), width)
    if network["kind"] == "residual-graph-v1":
        return GraphNetwork(layout, width, network["layers"], network["auxiliary"])
    raise ValueError(f"Unknown network {network['kind']}")


class Inference(nn.Module):
    def __init__(self, model):
        super().__init__()
        self.model = model

    def forward(self, nodes, context, sources, targets, degree, graph, sizes):
        return self.model(nodes, context, sources, targets, degree, graph, sizes, auxiliary=False)[:3]
