"""Apply the trainer's per-row transforms without changing vertex or target order."""

from math import prod

import torch


def _source_indices(sides, order, flips):
    """Map output cells back to source cells for all rows, with x fastest."""
    strides = order.new_tensor([prod(sides[:i]) for i in range(len(sides))])[order]
    source = order.new_zeros((len(order), 1))
    for axis, side in enumerate(sides):
        coord = torch.arange(side, device=order.device)
        coord = torch.where(flips[:, axis, None], side - 1 - coord, coord)
        # Each successive axis wraps the faster axes already in source.
        term = coord * strides[:, axis, None]
        source = (term[:, :, None] + source[:, None, :]).flatten(1)
    return source


def transform_grid(inputs, grid, transforms):
    """Translate then orient each row. Slots and geometry share the same map."""
    sides, pixels = grid["sideLens"], grid["connPx"]
    slots, geometry = inputs["slots"], inputs["geometry"]
    batch, size, channels = geometry.shape
    if len(transforms) != batch:
        raise ValueError("Expected one grid transform per training row.")
    order = slots.new_tensor([t["order"] for t in transforms])
    flips = slots.new_tensor([t["flips"] for t in transforms], dtype=torch.bool)
    offsets = slots.new_tensor([t["offset"] for t in transforms])

    # The shift fits the embedded box, so only zero padding can wrap.
    source = (_source_indices(sides, order, flips) - offsets[:, None]) % size
    cells = torch.arange(batch * size, device=slots.device)
    source = (cells[::size, None] + source).flatten()
    geometry = geometry.view(-1, channels).index_select(0, source).view(batch, size, channels)

    # Orient edge subpixels inside each cell. Channel zero stays the validity plane.
    if pixels > 1:
        subpixels = _source_indices((pixels,) * len(sides), order, flips)
        channel = torch.nn.functional.pad(subpixels + 1, (1, 0))
        geometry = geometry.gather(2, channel[:, None, :].expand_as(geometry))

    destination = torch.empty_like(cells).index_copy_(0, source, cells)
    return dict(inputs, slots=destination.index_select(0, slots), geometry=geometry)
