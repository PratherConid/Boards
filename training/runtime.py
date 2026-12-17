"""Process-level resource settings and the project write boundary."""

import os
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
OUTPUTS = ("sites", "extras", "values")


def input_names(spec):
    if "grid" in spec:
        return ("nodes", "context", "slots", "geometry")
    return ("nodes", "context", "sources", "targets", "degree", "graph", "sizes")


def grid_shape(grid):
    """The two fixed trailing dimensions of the geometry tensor."""
    from math import prod
    sides = grid["sideLens"]
    return prod(sides), 1 + grid["connPx"] ** len(sides)


def inside(path: Path) -> Path:
    path = path.resolve()
    if not path.is_relative_to(ROOT):
        raise ValueError(f"Write path is outside Boards: {path}")
    return path


def configure():
    # Set before importing numerical libraries. Keep framework caches local.
    cache = inside(ROOT / "checkpoints" / ".cache")
    cache.mkdir(parents=True, exist_ok=True)
    os.environ.update(
        OMP_NUM_THREADS="1", MKL_NUM_THREADS="1", OPENBLAS_NUM_THREADS="1",
        TORCH_HOME=str(cache / "torch"), XDG_CACHE_HOME=str(cache),
        TORCHINDUCTOR_CACHE_DIR=str(cache / "inductor"),
        CUDA_CACHE_PATH=str(cache / "cuda"), CUDA_CACHE_DISABLE="1",
        TMP=str(cache), TEMP=str(cache), TMPDIR=str(cache),
    )


def configure_torch():
    import torch
    torch.set_num_threads(1)
    torch.set_num_interop_threads(1)


def bootstrap():
    configure()
    configure_torch()
