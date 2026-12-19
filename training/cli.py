"""Train a Boards model from self-play or saved games."""

import argparse
from pathlib import Path

from native import default_runner
from options import EXPLORATION, POLICY_TARGETS, VALUE_TARGETS, exploration_flag


def parse_args():
    parser = argparse.ArgumentParser(
        description=__doc__,
        epilog="The optimizer batch size is training.batch in the run JSON. "
               "Use --batch-size for inference. Resume restores the saved experiment settings.",
    )
    parser.add_argument("--run", type=Path, required=True, help="Run directory inside Boards")
    parser.add_argument("--config", type=Path, help="Run JSON, required for a new run")
    parser.add_argument("--runner", type=Path, default=default_runner(), help="Path to the boards-ai executable")
    parser.add_argument("--resume", action="store_true", help="Continue the run with its saved settings")
    parser.add_argument("--warm-start", type=Path, metavar="WEIGHTS",
                        help="Start the learner and first self-play games from supplied PyTorch weights")
    parser.add_argument("--retrain", type=Path, nargs="+", default=[], metavar="DATA",
                        help="Train once on saved JSONL games or dataset snapshots without self-play")
    parser.add_argument("--iterations", type=int, default=1,
                        help="Total iterations to complete, including any already committed (default 1)")
    tuning = parser.add_argument_group("saved experiment settings", "Overrides the corresponding run JSON fields.")
    settings = []

    def option(flag, key, kind, help_text, **kwargs):
        settings.append(key)
        if kind in (int, float):
            kwargs["metavar"] = "N" if kind is int else "X"
        tuning.add_argument("--" + flag, dest=key, type=kind, default=argparse.SUPPRESS,
                            help=f"{help_text} ({key})", **kwargs)

    option("past-occu", "encoderOptions.pastOccu", int,
           "Add N previous Go occupancies, newest first. Omit for current board only")
    option("n-bound", "encoderOptions.nBound", int,
           "Go vertex bound for liberty channels and group sizes across all board draws")
    option("initial-games", "search.initialGames", int, "Games before the first update, default search.games")
    option("games-per-iteration", "search.games", int, "Games per subsequent collection")
    option("full-visits", "search.visits", int, "Simulations per full self-play decision")
    option("cheap-visits", "search.cheapVisits", int, "Simulations per cheap self-play decision")
    option("cheap-probability", "search.cheapProbability", float, "Probability of a cheap search")
    descriptions = {
        "rootNoiseWeight": "Dirichlet mixture weight on full searches, 0 disables noise",
        "rootNoiseConcentration": "Total Dirichlet concentration over the legal root actions",
        "forcedPlayouts": "Forced visit coefficient on full searches, 0 disables forcing",
        "rootTemperatureEarly": "Opening policy temperature before noise",
        "rootTemperature": "Late-game policy temperature before noise",
        "moveTemperatureEarly": "Opening move sampling temperature, 0 for greedy",
        "moveTemperature": "Late-game move sampling temperature, 0 for greedy",
    }
    for key, default in EXPLORATION.items():
        option(exploration_flag(key), "search.exploration." + key, float,
               f"{descriptions[key]}, default {default}")
    option("policy-target", "training.policyTarget", str, "Training weights for root actions", choices=POLICY_TARGETS)
    option("value-targets", "training.valueTargets", str, "Final outcome, blended or separate horizons",
           choices=VALUE_TARGETS)
    parser.add_argument("--workers", type=int, default=2, help="Search workers (default 2)")
    parser.add_argument("--games-per-worker", type=int, default=3,
                        help="Concurrent games per worker (default 3)")
    parser.add_argument("--batch-size", type=int, default=16,
                        help="Maximum inference batch size (default 16)")
    parser.add_argument("--wait-us", type=int, help="Maximum time to gather a neural batch in microseconds")
    parser.add_argument("--cache-mib", type=int, help="Prediction cache per inference service in MiB (0 disables)")
    parser.add_argument("--batch-mib", type=int, help="Maximum packed input size per inference batch in MiB")
    parser.add_argument("--inference-timeout-ms", type=int,
                        help="Abort a stalled model load or batch after this many milliseconds (default off)")
    parser.add_argument("--device", choices=("cpu", "cuda"), default="cpu",
                        help="Training and self-play inference device (default cpu)")
    args = parser.parse_args()
    args.overrides = {}
    for key in settings:
        if key in vars(args):
            args.overrides[key] = vars(args).pop(key)
    return args
