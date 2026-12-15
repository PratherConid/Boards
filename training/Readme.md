# Boards self-play and training

You can play and analyze games with the [heuristic engines](../Readme.md#play-and-analyze-with-ai) without installing Python. The native runner plays any current game using its Rust rules. Othello has the first feature encoder and PyTorch trainer. See [experiments](Experiments.md) for measurements of the trained checkpoints. Keep installed weights in `models/` and training runs in `checkpoints/`. Git ignores both directories.

## Run a small experiment

Run these commands from the repository root. The examples use PowerShell and the default Cargo target directory. On other platforms use `target/release/boards-ai` and the Python executable from your virtual environment. If you set `CARGO_TARGET_DIR`, use that directory in place of `target`.

```powershell
cargo build --locked --release --features training --bin boards-ai
$runner = ".\target\release\boards-ai.exe"
$run = ".\checkpoints\trial"
New-Item -ItemType Directory -Force -Path $run | Out-Null
$model = Join-Path $run "trial.json"
& $runner selfplay --games 120 --sizes 4,6,8,6x8 --visits 96 --workers 2 --seed 431 --output "$run\games.jsonl"
```

The executable runs all searches and simulations directly in Rust. For offline training, use Python 3.10 or later with NumPy and a CPU build of PyTorch.

```powershell
python -m venv .venv
$python = ".\.venv\Scripts\python.exe"
& $python -m pip install -r training/requirements.txt
& $python training/train.py "$run\games.jsonl" --epochs 12 --threads 2 --seed 29 --out $model --verify $runner
& $runner match --model $model --against position-mobility --games 60 --sizes 6,8,6x8 --opening 6 --ms 10 --workers 2 --seed 923 --output "$run\matches.jsonl"
& $python training/evaluate.py "$run\matches.jsonl"
```

Use fresh output filenames. The tools refuse to overwrite a dataset or model. The example exercises the pipeline. Use a larger independent match to judge playing strength.

Load `trial.json` through **AI → Local AI settings** in a local Othello game, then select **Neural**. For another generation, pass `--model $model` to self-play and `--resume $model` to training. [Install a model](../Readme.md#using-an-othello-model) separately for online seats and terminal play. The browser never uploads a local checkpoint to the match server.

**Laptop parallelism.** Keep all concurrent AI tests together below 16 workers on this laptop. Count game workers, evaluator threads, trainer threads, concurrent tests and nested numerical libraries. The examples run in sequence. Search inside one game is single-threaded. The optional batch service adds one thread per neural model. Use `--threads` for PyTorch and `--workers` for the Rust runner.

## Play on another board

Export a game from Boards as JSON, then substitute `--config` for `--sizes`.

```powershell
& $runner selfplay --config my-game.json --games 8 --visits 64 --output games-on-my-board.jsonl
& $runner match --config my-game.json --games 20 --against random --visits 96 --output versus-random.jsonl
```

- **Setup.** The runner takes the resolved configuration from an exported record or a complete configuration object. It starts at the initial position and ignores the saved moves, clock and seat assignments. A saved Cleg board uses its resolved graph. Without a configuration, the default is 8×8 Othello. A comma-separated size list cycles by game in self-play and by pair in a match.
- **Players.** Self-play uses one evaluator for all seats and supports multiplayer configurations. Matches require two seats. Use a [registered game-specific ID](../Readme.md#built-in-evaluators) with `--model` and `--against`, such as `--model mobility --against corners` for Othello. The runner defaults to the game's first built-in evaluator. For neural inference supply a JSON path or explicitly select the evaluator with `--model neural=models/othello/generation-d.json`. Chess registers `random` and Go registers `random-no-eye-fill` for either side. All games also support `--against random` for an unfiltered random opponent. Use `--opening 0` to apply the selected players from the first move. Direct players record moves without searches or training targets.
- **Budget.** `--visits` specifies additional simulations for a whole decision. Each simulation continues through Finish. A match can use `--ms` instead. The deadline is checked between simulations, so a slow simulation or reporting can exceed the allowance. `--max-events` defaults to 10,000 moves and chance events per game. Reaching it without a result aborts generation, preventing a stalled game from receiving a fabricated label.
- **Inference.** `--inference inline` is the default. Each worker has its own model cache. `--inference batch` sends feature tables through a bounded queue shared by independent games. The service coalesces available requests without waiting to fill a batch.
- **Reproducibility.** Each game has an index and deterministic streams derived from `--seed`. Workers can complete in any order. Compare fixed-visit results by index. Wall-time matches vary with machine load.

To check a dataset, build Boards once and use the app's replay code. The first replay command below streams the whole file and checks each game's moves, chance outcomes, final ply, result and seat values. For self-play it also checks each training example's actor, ply, value, legal actions and visit counts. The second command extracts one game by its zero-based index for import in Boards.

```powershell
npm run build
node training/replay.mjs games-on-my-board.jsonl
node training/replay.mjs games-on-my-board.jsonl 0 review.json
```

## Read the output

`selfplay` and `match` print a JSON summary. Search counts, visits, latency percentiles in microseconds and match results refer to the requested engines in command-line order. A random opponent performs no searches. Throughput includes game setup, applying moves and recording results.

A match reverses seats after each game. Both sides of a pair start with the same random opening, four plies by default. Use an even game count. The evaluator gives a win one point, a draw half a point and a loss zero. It computes standard error across **pairs** to account for the common opening. Choose a fresh seed for evaluation and compare models with the same allowed time on the same machine.

Each line of the optional match file or required self-play file is one complete game. The [writer](../src/ai/runner/play.rs) records configuration, ordered move and chance events, final result, values in seat order, and search totals. Only self-play writes training examples.

| Example field | Meaning |
| --- | --- |
| `node`, `ply`, `actor` | Number of preceding events, game ply and acting seat. Several events can share a ply. |
| `draft`, `selected` | Selection prefix and the actual next action, which can be Finish. |
| `policy` | One triple per legal action containing its ID, raw visits and adjusted target visits. Zero-visit legal actions stay in the mask. |
| `features` | Optional rows supplied by the game's Rust encoder. |
| `value` | Final utility of the acting seat, including consecutive turns and multiplayer ties. |

## Training choices

The [self-play policy](../src/ai/runner/targets.rs) mixes 20% Dirichlet noise into root priors. The first half-board of plies samples completed moves by visits. Later plies take the highest ranked candidate. On full searches, forced exploration gives underexplored root actions extra visits. The adjusted targets remove those overrides from actions below the leading count. This leaves search statistics intact. Only genuine choices along the selected path supply examples.

- **Visit budgets.** Full searches are the default. Set `--cheap-probability 0.65 --cheap-visits 32` to sample a smaller budget for some decisions. Cheap decisions advance play and supply no training examples. The remaining decisions still use the full budget.
- **Targets.** Training uses adjusted visits by default. `--raw-visits` uses the same games and masks with the original visit counts. `--surprise` requires `--resume` and weights both losses by one plus the KL divergence from the search target to the frozen model's legal policy, normalized within each minibatch. Validation stays unweighted.
- **Validation.** The trainer sorts by game index, holds out about 10% of games and buckets positions by vertex count. It keeps the checkpoint with the lowest sum of held-out policy cross-entropy and value mean squared error. `--verify` sends representative feature tables to `boards-ai predict` and checks Rust logits and values against PyTorch.
- **Model.** The [Othello encoder](../src/games/othello/ai/neural.rs) produces 16 integer features per vertex covering occupation, mobility, corners, neighboring discs, game phase and flips. [PyTorch](othello.py) applies a shared ReLU layer of width 32 by default. One output supplies the vertex policy. The other contributes to the acting seat's value, pooled by summing and dividing by the square root of the vertex count before bias and tanh. The Rust evaluator checks the `boards-pointwise-v1` format and `othello-v1` encoder and applies the legal mask after inference.
