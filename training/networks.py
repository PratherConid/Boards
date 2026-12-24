"""The training and self-play networks."""

import torch
from torch import Tensor, nn

from outputs import Predictions, utility_head, value_head


def sum_rows(rows: Tensor, index: Tensor, like: Tensor) -> Tensor:
    """One row for every destination, including those with no incoming edges."""
    dest = rows.new_zeros((like.shape[0], rows.shape[1]))
    return dest.scatter_add(0, index[:, None].expand_as(rows), rows)


class Pointwise(nn.Module):
    """Othello's original shared hidden layer and square-root value scaling."""

    def __init__(self, layout: dict, width: int, temporal: bool = False):
        super().__init__()
        self.hidden = nn.Linear(len(layout["inputs"]["vertex"]), width)
        self.policy = nn.Linear(width, 1, bias=False)
        self.value = nn.Linear(width, 1, bias=False)
        self.value_bias = nn.Parameter(torch.zeros(()))
        self.temporal = value_head(width, layout["outputs"], temporal=True) if temporal else None

    def forward(self, nodes, context, sources, targets, degree, graph, sizes, *, ownership=True, temporal=True):
        h = self.hidden(nodes).relu()
        pooled = sum_rows(self.value(h), graph, sizes) / sizes.sqrt()
        horizons = None
        if temporal and self.temporal is not None:
            horizons = self.temporal(sum_rows(h, graph, sizes) / sizes.sqrt())
        return Predictions(self.policy(h).flatten(), sizes * 0, (pooled + self.value_bias).tanh(), temporal=horizons)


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
    """Ownership and temporal projections only participate in training."""

    def __init__(self, layout: dict, width: int, layers: int, auxiliary: bool, temporal: bool = False):
        super().__init__()
        inputs, outputs = layout["inputs"], layout["outputs"]
        self.input = nn.Linear(len(inputs["vertex"]) + len(inputs["global"]), width)
        self.blocks = nn.ModuleList(MessageBlock(width) for _ in range(layers))
        self.policy = nn.Linear(width, 1)
        self.extras = nn.Linear(width, len(outputs["extras"]))
        self.values = value_head(width, outputs)
        self.utilities = utility_head(width, outputs)
        self.ownership = nn.Linear(width, len(outputs["ownership"])) if auxiliary else None
        self.temporal = value_head(width, outputs, temporal=True) if temporal else None

    def forward(self, nodes, context, sources, targets, degree, graph, sizes, *, ownership=True, temporal=True):
        x = torch.cat((nodes, context.index_select(0, graph)), dim=1)
        h = self.input(x).relu()
        for block in self.blocks:
            h = block(h, sources, targets, degree, graph, sizes)
        board = pool(h, graph, sizes)
        labels = self.ownership(h) if ownership and self.ownership is not None else None
        horizons = self.temporal(board) if temporal and self.temporal is not None else None
        utilities = self.utilities(board) if self.utilities is not None else None
        return Predictions(self.policy(h).flatten(), self.extras(board), self.values(board), labels, horizons, utilities)


class Inference(nn.Module):
    def __init__(self, model):
        super().__init__()
        self.model = model

    def forward(self, *inputs):
        prediction = self.model(*inputs, ownership=False, temporal=False)
        outputs = prediction.sites, prediction.extras, prediction.outcomes()
        return outputs if prediction.utilities is None else (*outputs, prediction.utilities)
