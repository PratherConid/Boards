"""Apply the trainer's grid transform without changing vertex or target order."""

from math import prod

import torch


def transform_grid(inputs, sides, pixels, order, flips, offsets):
    """Translate each row within its grid, then orient the whole minibatch."""
    nodes, context, slots, geometry = inputs
    batch, _, channels = geometry.shape
    size = prod(sides)

    def remap(indices, shape):
        return indices.reshape(shape).permute(order).flip(flips).flatten()

    # For each output cell find its original cell. Rust bounds the shift by
    # the embedded box, so only zero padding can wrap within a row's grid.
    source = remap(torch.arange(size, device=slots.device), sides)
    if offsets:
        source = (source - slots.new_tensor(offsets)[:, None]) % size
    cells = torch.arange(batch * size, device=slots.device)
    source = (cells[::size, None] + source).flatten()
    geometry = geometry.view(-1, channels).index_select(0, source).view(batch, size, channels)

    # Edge subpixels rotate and reflect within their cell. Channel zero is validity.
    if pixels > 1:
        indices = torch.arange(channels, device=slots.device)
        subpixels = remap(indices[1:], (pixels,) * len(sides))
        geometry = geometry.index_select(2, torch.cat((indices[:1], subpixels)))

    # Write features to the new cells. Slots include the batch offset. Their
    # order, vertex IDs, legal targets and ownership labels all stay intact.
    destination = torch.empty_like(cells).index_copy_(0, source, cells)
    return nodes, context, destination.index_select(0, slots), geometry
