"""Train a Boards model from self-play or saved games."""

import argparse
from pathlib import Path

from native import default_runner


def parse_args():
    parser = argparse.ArgumentParser(
        description=__doc__,
        epilog="In the run JSON, search.games sets later collection sizes, search.visits sets the "
               "search budget and training.batch sets the optimizer batch size.",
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
    parser.add_argument("--initial-games", type=int, metavar="N",
                        help="Games before the first update, using uniform MCTS unless warm-started "
                             "(overrides search.initialGames, default search.games)")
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
    return parser.parse_args()
