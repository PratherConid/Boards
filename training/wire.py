"""Tensor and message framing shared by both local workers."""

import struct
from math import prod

import numpy as np


def shape(port, counts):
    return (counts[port["axis"]], *port["dims"])


def read_batch(stream, ports, counts):
    # One contiguous payload. Optional model ports are still sent on the wire.
    arrays = [(shape(p, counts), np.dtype(p["dtype"]).newbyteorder("<")) for p in ports]
    data = bytearray(sum(prod(dims) * dtype.itemsize for dims, dtype in arrays))
    if stream.readinto(data) != len(data):
        raise EOFError("Incomplete tensor payload")
    result, offset = [], 0
    for dims, dtype in arrays:
        array = np.ndarray(dims, dtype, buffer=data, offset=offset)
        result.append(array)
        offset += array.nbytes
    return result


def write(stream, data):
    stream.write(struct.pack("<Q", len(data)))
    stream.write(data)
    stream.flush()
