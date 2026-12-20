"""Apply a Rust-selected orientation to a full batch of training tensors."""

from math import prod

import torch


def reorient(inputs, sides, pixels, order, flips):
    """Use one orientation for the whole minibatch, including every prefix."""
    nodes, context, slots, geometry = inputs

    def remap(indices, shape):
        return indices.reshape(shape).permute(order).flip(flips).flatten()

    # Read static channels from the old cells. Within each cell its edge
    # pixels transform along exactly the same axes. Channel zero is validity.
    cells = torch.arange(prod(sides), device=slots.device)
    source = remap(cells, sides)
    geometry = geometry.index_select(1, source)
    if pixels > 1:
        channels = torch.arange(geometry.shape[2], device=slots.device)
        subpixels = remap(channels[1:], (pixels,) * len(sides))
        geometry = geometry.index_select(2, torch.cat((channels[:1], subpixels)))

    # Write features to the new cells. Slots include the batch offset. Their
    # order, vertex IDs, legal targets and ownership labels all stay intact.
    destination = torch.empty_like(cells).index_copy_(0, source, cells)
    offset = slots % cells.numel()
    slots = slots - offset + destination.index_select(0, offset)
    return nodes, context, slots, geometry
