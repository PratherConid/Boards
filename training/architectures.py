"""Network-specific settings and factories. Import torch only when building."""

import math
from dataclasses import dataclass
from typing import Callable

from options import fields, positive


@dataclass(frozen=True)
class Architecture:
    settings: Callable
    build: Callable
    uses_grid: bool = False


def _point_settings(network, grid, auxiliary):
    if auxiliary:
        raise ValueError("Pointwise has no ownership head")
    return fields(network, ("kind", "width"))


def _point(spec):
    from networks import Pointwise
    layout = spec["layout"]
    if len(layout["extras"]) != 1 or len(layout["values"]) != 1:
        raise ValueError("Pointwise needs one Finish slot and one value")
    net = spec["network"]
    return Pointwise(len(layout["vertex"]), net["width"], net["temporal"])


def _graph_settings(network, grid, auxiliary):
    net = fields(network, ("kind", "width", "layers"))
    positive(layers=net["layers"])
    return dict(net, auxiliary=auxiliary)


def _graph(spec):
    from networks import GraphNetwork
    net = spec["network"]
    return GraphNetwork(spec["layout"], net["width"], net["layers"], net["auxiliary"], net["temporal"])


def _cnn_settings(network, grid, auxiliary):
    sides = grid["sideLens"]
    if not isinstance(sides, list) or len(sides) not in (2, 3):
        raise ValueError("A CNN needs two or three grid side lengths")
    for side in sides:
        positive(side=side)
    scale, px = grid["embedScale"], grid["connPx"]
    if type(scale) not in (int, float) or not math.isfinite(scale) or scale <= 0:
        raise ValueError("Expected a finite positive embedScale")
    if type(px) is not int or px < 0:
        raise ValueError("Expected a nonnegative integer for connPx")
    net = fields(network, ("kind",), width=64, layers=max(sides), kernelSize=3)
    positive(layers=net["layers"], kernelSize=net["kernelSize"])
    if net["kernelSize"] < 3 or net["kernelSize"] % 2 == 0:
        raise ValueError("Expected an odd kernelSize of at least 3")
    return dict(net, auxiliary=auxiliary)


def _cnn(spec):
    from convolution import GridNetwork
    return GridNetwork(spec)


ARCHITECTURES = {
    "pointwise-v1": Architecture(_point_settings, _point),
    "residual-graph-v1": Architecture(_graph_settings, _graph),
    "residual-cnn-v1": Architecture(_cnn_settings, _cnn, uses_grid=True),
}


def architecture(network):
    kind = network.get("kind")
    if kind not in ARCHITECTURES:
        raise ValueError(f"Unknown network {kind}")
    return ARCHITECTURES[kind]


def configure(cfg):
    network = cfg["network"].copy()
    arch = architecture(network)
    grid = cfg.pop("grid")
    if arch.uses_grid:
        grid = cfg["grid"] = fields(grid, ("sideLens",), embedScale=1.0, connPx=0)
    elif grid is not None:
        raise ValueError("Unexpected grid for this architecture")
    # The head can remain in a warm-start checkpoint even when its loss is off.
    learn_ownership = cfg["training"]["ownership"] > 0
    auxiliary = network.pop("auxiliary", learn_ownership)
    if type(auxiliary) is not bool or (learn_ownership and not auxiliary):
        raise ValueError("network.auxiliary must be a boolean and enabled for positive ownership loss")
    cfg["network"] = arch.settings(network, grid, auxiliary)
    cfg["network"]["temporal"] = cfg["training"]["valueTargets"] == "separate"
    positive(width=cfg["network"]["width"])


def create_model(spec):
    arch = architecture(spec["network"])
    if arch.uses_grid != ("grid" in spec):
        raise ValueError("Network and input layout disagree")
    return arch.build(spec)
