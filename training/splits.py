"""Immutable additions to the run's training and validation assignments."""

import json
from pathlib import Path

from artifacts import checked, digest, encoded, immutable


def partition(items, previous, seed: int, fraction: float):
    """Return only new assignments. Snapshot imports and older splits take precedence."""
    additions = {}
    for item in items:
        if "partition" not in item or not item["rows"]:
            continue
        group, split = item["group"], item["partition"]
        if group in previous:
            expected = previous[group]
        else:
            expected = additions.setdefault(group, split)
        if split not in ("train", "valid") or expected != split:
            raise ValueError(f"Conflicting dataset partitions for group {group}")
    groups = sorted({g["group"] for g in items if g["rows"] and g["group"] not in previous} - additions.keys(),
                    key=lambda key: digest(encoded([seed, key])))
    if groups:
        valid = min(len(groups) - 1, max(1, round(len(groups) * fraction))) if fraction else 0
        if len(groups) == 1 and (previous or additions):
            valid = int(int(digest(encoded([seed, groups[0]])), 16) / 2**256 < fraction)
        for i, key in enumerate(groups):
            additions[key] = "valid" if i < valid else "train"
    return additions


class SplitLedger:
    """Keep one working map in memory. Restart verifies the linked deltas once."""

    def __init__(self, data: Path):
        self.directory = data / "splits"
        self.head = None
        self.groups = {}

    def read(self, head):
        if head != self.head:
            groups = {}
            key = head
            while key is not None:
                delta = json.loads(checked(self.directory / (key + ".json"), key))
                if groups.keys() & delta["groups"].keys():
                    raise ValueError("Split history contains a reassigned group")
                groups.update(delta["groups"])
                key = delta["parent"]
            self.head, self.groups = head, groups
        return self.groups

    def append(self, additions):
        if additions:
            delta = {"parent": self.head, "groups": additions}
            self.head = immutable(self.directory, ".json", encoded(delta))
            self.groups.update(additions)
        return self.head

    def assign(self, items, prior, seed, fraction):
        groups = self.read(prior["head"])
        additions = partition(items, groups, seed, fraction)
        head = self.append(additions)
        assigned = [dict(g, partition=groups[g["group"]] if g["rows"] else "empty") for g in items]
        return assigned, dict(prior, head=head)

    def inherit(self, strategy: str, warm: Path | None, checkpoint):
        """Import a parent's complete map once, independent of its active replay window."""
        initial = {"strategy": strategy, "head": None, "knownAncestry": warm is None}
        if warm is None or "splitHistory" not in checkpoint:
            return initial
        history = checkpoint["splitHistory"]
        if history["strategy"] != strategy:
            return initial
        parent = SplitLedger(warm.parent / checkpoint["data"])
        if history["head"] and not parent.directory.exists():
            # A standalone weights file has no evidence of prior exposure.
            return initial
        head = self.append(parent.read(history["head"]))
        return dict(history, head=head)
