"""All new artifacts stay inside the project. Publish pointers last."""

import hashlib
import io
import json
import os
import tempfile
from contextlib import contextmanager
from pathlib import Path

from runtime import inside


def encoded(value) -> bytes:
    return json.dumps(value, sort_keys=True, allow_nan=False, separators=(",", ":")).encode()


def digest(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def file_digest(path: Path) -> str:
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def checked(path: Path, expected: str) -> bytes:
    data = path.read_bytes()
    if digest(data) != expected:
        raise ValueError(f"Checksum mismatch for {path}")
    return data


@contextmanager
def staging(path: Path):
    path = inside(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=path.parent, suffix=".partial", delete=False) as temp:
        pending = Path(temp.name)
    try:
        yield pending
        with pending.open("rb+") as f:
            os.fsync(f.fileno())
        os.replace(pending, path)
    finally:
        pending.unlink(missing_ok=True)


def write(path: Path, data: bytes):
    with staging(path) as pending:
        pending.write_bytes(data)


def save_json(path: Path, value):
    write(path, encoded(value) + b"\n")


def save_torch(path: Path, value):
    import torch
    # A stream gives the zip archive a stable internal name across staging files.
    with staging(path) as pending, pending.open("wb") as stream:
        torch.save(value, stream)


def load_torch(path: Path, expected: str):
    import torch
    return torch.load(io.BytesIO(checked(path, expected)), map_location="cpu", weights_only=True)


def immutable(directory: Path, suffix: str, data: bytes) -> str:
    key = digest(data)
    path = directory / (key + suffix)
    if not path.exists():
        write(path, data)
    if file_digest(path) != key:
        raise ValueError(f"Damaged artifact {path}")
    return key
