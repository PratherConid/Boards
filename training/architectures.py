"""Network-specific settings and factories. Import torch only when building."""

from dataclasses import dataclass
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


def _point_settings(network, grid, auxiliary):
    if auxiliary:
        raise ValueError("Pointwise has no ownership head")
    return fields(network, ("kind", "width"))


def _point(spec):
    from networks import Pointwise
    layout = spec["layout"]
    outputs = layout["outputs"]
    if (len(outputs["extras"]) != 1 or len(outputs["values"]) != 1
            or outputs.get("valueClasses") or outputs.get("utilities")):
        raise ValueError("Pointwise needs one Finish slot and one value")
    net = spec["network"]
    return Pointwise(layout, net["width"], net["temporal"])


def _graph_settings(network, grid, auxiliary):
    net = fields(network, ("kind", "width", "layers"))
    positive(layers=net["layers"])
    return dict(net, auxiliary=auxiliary)


def _graph(spec):
    from networks import GraphNetwork
    net = spec["network"]
    return GraphNetwork(spec["layout"], net["width"], net["layers"], net["auxiliary"], net["temporal"])


def _cnn_settings(network, grid, auxiliary):
    width = network["width"]
    layers = network.get("layers", max(grid["sideLens"]))
    positive(width=width, layers=layers)
    blocks = network.get("globalPoolingBlocks", (layers + 1) // 3)
    if type(blocks) is not int or not 0 <= blocks <= layers:
        raise ValueError(f"Expected globalPoolingBlocks to be an integer from 0 to {layers}")
    if blocks and width < 2:
        raise ValueError("Global pooling needs width of at least 2. Set globalPoolingBlocks to 0 for width 1.")
    default_channels = max(1, (width + 2) // 4) if blocks else 0
    net = fields(network, ("kind",), width=width, layers=layers, kernelSize=3,
                 globalPoolingBlocks=blocks, globalPoolingChannels=default_channels)
    channels = net["globalPoolingChannels"]
    minimum = 1 if blocks else 0
    if type(channels) is not int or not minimum <= channels < width:
        raise ValueError(f"Expected globalPoolingChannels to be an integer from {minimum} to {width - 1}")
    positive(kernelSize=net["kernelSize"])
    if net["kernelSize"] < 3 or net["kernelSize"] % 2 == 0:
        raise ValueError("Expected an odd kernelSize of at least 3")
    return dict(net, auxiliary=auxiliary)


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


def resolve(network, grid, *, ownership, temporal):
    """Resolve architecture parameters against the requested input and output heads."""
    network = network.copy()
    network.setdefault("width", 128)
    arch = architecture(network)
    if arch.uses_grid != (grid is not None):
        raise ValueError("Network and input layout disagree")
    auxiliary = network.pop("auxiliary", ownership)
    if type(auxiliary) is not bool or (ownership and not auxiliary):
        raise ValueError("Enable network.auxiliary for positive ownership loss")
    settings = arch.settings(network, grid, auxiliary)
    settings["temporal"] = temporal
    positive(width=settings["width"])
    return settings


def create_model(spec):
    arch = architecture(spec["network"])
    if arch.uses_grid != ("grid" in spec):
        raise ValueError("Network and input layout disagree")
    if spec["network"].get("auxiliary") and not spec["layout"]["outputs"]["ownership"]:
        raise ValueError("The encoder does not provide ownership targets")
    return arch.build(spec)
