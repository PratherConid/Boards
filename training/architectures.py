"""Network-specific settings and factories. Import torch only when building."""

from dataclasses import dataclass
from math import isfinite
from typing import Callable


def fields(data, required, **defaults):
    unknown = data.keys() - set(required) - defaults.keys()
    missing = set(required) - data.keys()
    if unknown or missing:
        raise ValueError(f"Unknown network fields {sorted(unknown)}, missing fields {sorted(missing)}")
    return {**defaults, **data}


def positive(**fields_to_check):
    for key, value in fields_to_check.items():
        if type(value) is not int or value <= 0:
            raise ValueError(f"Expected a positive integer for {key}")


@dataclass(frozen=True)
class Architecture:
    settings: Callable
    build: Callable
    uses_grid: bool = False


def _point_settings(network, grid):
    return fields(network, ("kind", "width"))


def _point(spec):
    from networks import Pointwise
    layout = spec["layout"]
    outputs = layout["outputs"]
    if outputs["extras"] != ["finish"]:
        raise ValueError("Pointwise requires a single Finish slot")
    return Pointwise(layout, spec["network"])


def _quarter_width(width):
    return max(1, (width + 2) // 4)


def _policy_channels(network):
    channels = network.get("policyChannels", _quarter_width(network["width"]))
    positive(policyChannels=channels)
    return channels


def _graph_settings(network, grid):
    net = fields(network, ("kind", "width", "layers"), policyChannels=_policy_channels(network))
    positive(layers=net["layers"])
    return net


def _graph(spec):
    from networks import GraphNetwork
    return GraphNetwork(spec["layout"], spec["network"])


def _cnn_settings(network, grid):
    width = network["width"]
    layers = network.get("layers", max(grid["sideLens"]))
    positive(layers=layers)
    blocks = network.get("globalPoolingBlocks", (layers + 1) // 3)
    if type(blocks) is not int or not 0 <= blocks <= layers:
        raise ValueError(f"Expected globalPoolingBlocks to be an integer from 0 to {layers}")
    if blocks and width < 2:
        raise ValueError("Global pooling needs width of at least 2. Set globalPoolingBlocks to 0 for width 1.")
    default_channels = _quarter_width(width) if blocks else 0
    net = fields(network, ("kind", "width"), layers=layers, kernelSize=3, policyChannels=_policy_channels(network),
                 globalPoolingBlocks=blocks, globalPoolingChannels=default_channels)
    channels = net["globalPoolingChannels"]
    minimum = 1 if blocks else 0
    if type(channels) is not int or not minimum <= channels < width:
        raise ValueError(f"Expected globalPoolingChannels to be an integer from {minimum} to {width - 1}")
    positive(kernelSize=net["kernelSize"])
    if net["kernelSize"] < 3 or net["kernelSize"] % 2 == 0:
        raise ValueError("Expected an odd kernelSize of at least 3")
    return net


def _cnn(spec):
    from convolution import GridNetwork
    return GridNetwork(spec)


ARCHITECTURES = {
    "pointwise-v1": Architecture(_point_settings, _point),
    "residual-graph-v1": Architecture(_graph_settings, _graph),
    "residual-cnn-v2": Architecture(_cnn_settings, _cnn, uses_grid=True),
}


def architecture(network):
    kind = network.get("kind")
    if kind not in ARCHITECTURES:
        raise ValueError(f"Unknown network {kind}")
    return ARCHITECTURES[kind]


def resolve(network, grid, *, ownership, heads, future_colors, score_board_size=None):
    """Resolve architecture parameters against the requested input and output heads."""
    network = network.copy()
    network.setdefault("width", 128)
    positive(width=network["width"])
    arch = architecture(network)
    if arch.uses_grid != (grid is not None):
        raise ValueError("Network and input layout disagree")
    # Only games with point totals provide a bound. At width 128 the
    # defaults match KataGo b10c128's 64 channels and six components.
    histogram = {}
    if score_board_size is not None:
        histogram = dict(scoreRadius=network.pop("scoreRadius", score_board_size + 60),
                         scoreChannels=network.pop("scoreChannels", (network["width"] + 1) // 2),
                         scoreComponents=network.pop("scoreComponents", 6))
        positive(**histogram)
    scales = network.pop("headScales", {})
    if not isinstance(scales, dict):
        raise ValueError("network.headScales must be an object")
    scales = fields(scales, (), temporalScore=20., scoreStdev=20., shortScoreError=150.,
                    varianceTime=40., shortValueError=0.25)
    for name, scale in scales.items():
        if type(scale) not in (float, int) or not isfinite(scale) or scale <= 0:
            raise ValueError(f"network.headScales.{name} must be finite and positive")
    ownership_head = network.pop("ownershipHead", ownership)
    if type(ownership_head) is not bool or (ownership and not ownership_head):
        raise ValueError("Enable network.ownershipHead for positive ownership loss")
    settings = arch.settings(network, grid)
    settings.update(ownershipHead=ownership_head, heads=heads,
                    headScales={name: scale for name, scale in scales.items() if heads[name]})
    if heads["futurePlies"]:
        positive(futureColors=future_colors)
        settings["futureColors"] = future_colors
    if heads["scoreDistribution"]:
        if not histogram:
            raise ValueError("The game does not provide score targets")
        settings.update(histogram)
    return settings


def create_model(spec):
    arch = architecture(spec["network"])
    if arch.uses_grid != ("grid" in spec):
        raise ValueError("Network and input layout disagree")
    if spec["network"]["ownershipHead"] and not spec["layout"]["outputs"]["ownership"]:
        raise ValueError("The encoder does not provide ownership targets")
    return arch.build(spec)
