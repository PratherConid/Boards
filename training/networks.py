"""The training and self-play networks."""

import torch
from torch import nn

from outputs import BoardHeads
from policy import FutureActions, Policy, PolicyHead
from pooling import GraphPool, sum_rows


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
        self.future = FutureActions(width, len(layout["outputs"]["extras"]), cfg["heads"]["futureActions"])
        self.heads = BoardHeads(cfg, layout["outputs"])

    def forward(self, nodes, context, sources, targets, degree, graph, sizes, *, ownership=True, supervised=True):
        h = self.hidden(vertex_inputs(nodes, context, graph)).relu()
        board = sum_rows(h, graph, sizes) / sizes.sqrt()
        policy = Policy(self.policy(h).flatten(), sizes * 0, self.future(h, board, supervised))
        return self.heads(board, h, policy, sizes, supervised=supervised, ownership=ownership)


class MessageBlock(nn.Module):
    def __init__(self, width: int):
        super().__init__()
        self.update = nn.Sequential(
            nn.Linear(3 * width + 1, width),
            nn.ReLU(),
            nn.Linear(width, width),
            nn.LayerNorm(width),
        )

    def forward(self, h, sources, targets, degree, pool: GraphPool):
        messages = sum_rows(h.index_select(0, sources), targets, h)
        neighbors = messages / degree.clamp_min(1)
        board = pool.broadcast(pool.mean(h))
        update = self.update(torch.cat((h, neighbors, degree, board), dim=1))
        return (h + update).relu()


class GraphNetwork(nn.Module):
    def __init__(self, layout: dict, cfg: dict):
        super().__init__()
        inputs, outputs = layout["inputs"], layout["outputs"]
        width = cfg["width"]
        self.input = nn.Linear(len(inputs["vertex"]) + len(inputs["global"]), width)
        self.blocks = nn.ModuleList(MessageBlock(width) for _ in range(cfg["layers"]))
        self.policy = PolicyHead(width, cfg["policyChannels"], len(outputs["extras"]), cfg["heads"]["futureActions"])
        self.heads = BoardHeads(cfg, outputs)

    def forward(self, nodes, context, sources, targets, degree, graph, sizes, *, ownership=True, supervised=True):
        pool = GraphPool(graph, sizes)
        h = self.input(vertex_inputs(nodes, context, graph)).relu()
        for block in self.blocks:
            h = block(h, sources, targets, degree, pool)
        policy = self.policy(h, pool, supervised=supervised)
        return self.heads(pool.mean(h), h, policy, sizes,
                          supervised=supervised, ownership=ownership)


class Inference(nn.Module):
    def __init__(self, model):
        super().__init__()
        self.model = model

    def forward(self, *inputs):
        return self.model(*inputs, supervised=False).inference()
