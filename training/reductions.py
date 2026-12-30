"""Supervised reductions for batches whose rows use different model channels."""

import torch.nn.functional as F


def masked_mean(terms, mask):
    """Average each row and horizon over its real channels. Empty axes contribute zero."""
    weights = mask.view(mask.shape[0], *([1] * (terms.ndim - 2)), mask.shape[1])
    return (terms * weights).sum(-1) / weights.sum(-1).clamp_min(1)


def site_cross_entropy(logits, target, mask, graph):
    """Exclude absent classes from the softmax for every vertex and offset."""
    valid = mask.bool().index_select(0, graph)
    if logits.ndim == 3:
        valid = valid.unsqueeze(1)
    scores = logits.masked_fill(~valid, -float("inf"))
    return F.cross_entropy(scores.reshape(-1, scores.shape[-1]), target.flatten(),
                           reduction="none", ignore_index=-1).view_as(target)
