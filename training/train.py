"""Fit a Boards model from Rust self-play, export portable JSON and verify inference."""

import argparse
from copy import deepcopy
import json
import os
from pathlib import Path
import random
import subprocess

os.environ.setdefault("OPENBLAS_NUM_THREADS", "1")
os.environ.setdefault("OMP_NUM_THREADS", "1")
os.environ.setdefault("MKL_NUM_THREADS", "1")

import torch
from othello import Network, load_games


@torch.no_grad()
def surprise_weights(teacher, x, legal, policy):
    # Score disagreement with the frozen behavior model, before adding
    # root noise. Do not change the target distribution or validation loss.
    logits, _ = teacher(x)
    log_prior = logits.masked_fill(~legal, -1e9).log_softmax(dim=1)
    divergence = (policy * (policy.clamp_min(1e-12).log() - log_prior)).sum(dim=1)
    weight = 1 + divergence.clamp_min(0)
    return weight / weight.mean()


def epoch(net, dataset, batch_size, optimizer=None, teacher=None):
    train = optimizer is not None
    net.train(train)
    totals = torch.zeros(3)
    with torch.set_grad_enabled(train):
        for x, legal, policy, target in dataset.batches(batch_size, train):
            logits, values = net(x)
            log_probs = logits.masked_fill(~legal, -1e9).log_softmax(dim=1)
            weights = surprise_weights(teacher, x, legal, policy) if teacher else 1
            policy_loss = (-(policy * log_probs).sum(dim=1) * weights).mean()
            value_loss = ((values - target).square() * weights).mean()
            if train:
                optimizer.zero_grad(set_to_none=True)
                (policy_loss + value_loss).backward()
                torch.nn.utils.clip_grad_norm_(net.parameters(), 2.0)
                optimizer.step()
            with torch.no_grad():
                correct = (log_probs.argmax(1) == policy.argmax(1)).float().mean()
                totals += torch.stack((policy_loss, value_loss, correct)) * len(x)
    return (totals / dataset.size).tolist()


@torch.no_grad()
def verify(net, dataset, runner, output):
    inputs = [table[0][0].tolist() for table in dataset.tables]
    result = subprocess.run(
        [str(runner.resolve()), "predict", "--model", str(output)],
        input=json.dumps(inputs), text=True, check=True, stdout=subprocess.PIPE,
    )
    predictions = json.loads(result.stdout)
    for x, pred in zip(inputs, predictions, strict=True):
        policy, value = net(torch.tensor([x], dtype=torch.float32))
        torch.testing.assert_close(policy[0], torch.tensor(pred["logits"]), rtol=1e-4, atol=1e-4)
        torch.testing.assert_close(value[0], torch.tensor(pred["value"]), rtol=1e-4, atol=1e-4)
    size_unit = "size" if len(inputs) == 1 else "sizes"
    print(f"Rust and PyTorch agree on {len(inputs)} board {size_unit}.")


def main():
    args = argparse.ArgumentParser(description=__doc__)
    args.add_argument("records", type=Path, nargs="+")
    args.add_argument("--out", type=Path, required=True)
    args.add_argument("--resume", type=Path)
    args.add_argument("--surprise", action="store_true",
                      help="Give more weight to positions where search disagrees with the --resume model")
    args.add_argument("--raw-visits", action="store_true",
                      help="Use unpruned visits from the same games for a controlled comparison")
    args.add_argument("--verify", type=Path, help="Path to the boards-ai executable")
    args.add_argument("--epochs", type=int, default=12)
    args.add_argument("--width", type=int, default=32)
    args.add_argument("--batch", type=int, default=128)
    args.add_argument("--threads", type=int, default=2)
    args.add_argument("--seed", type=int, default=1)
    opts = args.parse_args()
    if min(opts.epochs, opts.width, opts.batch, opts.threads) < 1 or opts.width > 256:
        args.error("Expected positive settings and a hidden width of at most 256.")
    if opts.surprise and not opts.resume:
        args.error("--surprise requires the checkpoint that generated the data via --resume")
    if opts.out.exists():
        args.error(f"Output already exists: {opts.out}")
    torch.set_num_threads(opts.threads)
    torch.set_num_interop_threads(1)
    torch.manual_seed(opts.seed)
    random.seed(opts.seed)
    train, valid = load_games(opts.records, opts.seed, opts.raw_visits)
    print(f"Training on {train.size} positions, validating on {valid.size}.")
    net = Network.load(opts.resume) if opts.resume else Network(opts.width)
    teacher = deepcopy(net).eval() if opts.surprise else None
    optimizer = torch.optim.AdamW(net.parameters(), lr=0.002)
    best, checkpoint = float("inf"), None
    for i in range(1, opts.epochs + 1):
        epoch(net, train, opts.batch, optimizer, teacher)
        p, v, accuracy = epoch(net, valid, opts.batch)
        print(f"Epoch {i}   policy {p:.4f}   value MSE {v:.4f}   top move {accuracy:.1%}", flush=True)
        if p + v < best:
            best, checkpoint = p + v, net.export()
    if checkpoint is None:
        raise RuntimeError("No finite validation loss")
    with opts.out.open("x", encoding="utf-8") as output:
        json.dump(checkpoint, output, allow_nan=False, separators=(",", ":"))
        output.write("\n")
    if opts.verify:
        verify(Network.load(opts.out), valid, opts.verify, opts.out)


if __name__ == "__main__":
    main()
