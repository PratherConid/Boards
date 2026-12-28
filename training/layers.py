"""Projection and weight initialization shared by neural heads."""

from math import prod, sqrt

from torch import nn


def projection(width, *shape):
    return nn.Sequential(nn.Linear(width, prod(shape)), nn.Unflatten(1, shape))


def init_weights(tensor, fan_in, scale):
    # Truncating a standard normal at ±2 leaves a standard deviation of 0.8796.
    std = scale / (sqrt(fan_in) * 0.8796256610342398)
    nn.init.trunc_normal_(tensor, std=std, a=-2 * std, b=2 * std)
