"""The training and self-play networks."""

import torch
from torch import Tensor, nn

from outputs import BoardHeads


def sum_rows(rows: Tensor, index: Tensor, like: Tensor) -> Tensor:
    """One row for every destination, including those with no incoming edges."""
    dest = rows.new_zeros((like.shape[0], rows.shape[1]))
    return dest.scatter_add(0, index[:, None].expand_as(rows), rows)


def vertex_inputs(nodes, context, graph):
    return torch.cat((nodes, context.index_select(0, graph)), dim=1) if context.shape[1] else nodes


class Pointwise(nn.Module):
    """Othello's site scorer pools hidden features with square-root size scaling."""

    def __init__(self, layout: dict, cfg: dict):
        super().__init__()
        inputs = layout["inputs"]
        width = cfg["width"]
        self.hidden = nn.Linear(len(inputs["vertex"]) + len(inputs["global"]), width)
        self.policy = nn.Linear(width, 1, bias=False)
        self.heads = BoardHeads(cfg, layout["outputs"])

    def forward(self, nodes, context, sources, targets, degree, graph, sizes, *, ownership=True, supervised=True):
        h = self.hidden(vertex_inputs(nodes, context, graph)).relu()
        board = sum_rows(h, graph, sizes) / sizes.sqrt()
        return self.heads(board, h, self.policy(h).flatten(), sizes * 0, sizes, supervised=supervised, ownership=ownership)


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
    def __init__(self, layout: dict, cfg: dict):
        super().__init__()
        inputs, outputs = layout["inputs"], layout["outputs"]
        width = cfg["width"]
        self.input = nn.Linear(len(inputs["vertex"]) + len(inputs["global"]), width)
        self.blocks = nn.ModuleList(MessageBlock(width) for _ in range(cfg["layers"]))
        self.policy = nn.Linear(width, 1)
        self.extras = nn.Linear(width, len(outputs["extras"]))
        self.heads = BoardHeads(cfg, outputs)

    def forward(self, nodes, context, sources, targets, degree, graph, sizes, *, ownership=True, supervised=True):
        h = self.input(vertex_inputs(nodes, context, graph)).relu()
        for block in self.blocks:
            h = block(h, sources, targets, degree, graph, sizes)
        board = pool(h, graph, sizes)
        return self.heads(board, h, self.policy(h).flatten(), self.extras(board), sizes,
                          supervised=supervised, ownership=ownership)


class Inference(nn.Module):
    def __init__(self, model):
        super().__init__()
        self.model = model

    def forward(self, *inputs):
        return self.model(*inputs, supervised=False).inference()
