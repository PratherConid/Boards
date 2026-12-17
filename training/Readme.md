# Self-play and training

Use [the play instructions](../Readme.md#using-a-neural-model) if you already have a Boards ONNX model. Python is needed for training and native neural self-play. Browser, terminal and server play use the exported model directly.

[Rust](../src/ai/runner/) owns game generation, rule history, search, legal actions, visit targets and replay. A [Python worker](serve.py) runs a single batched forward pass for all the positions in each request. Self-play loads PyTorch weights into the [same network](networks.py) that the optimizer trains. Promotion matches load the ONNX export. The [AI plan](../AI_Plan.md) describes the boundaries, experiments and limitations.

## First run

Run these PowerShell commands from the repository root with the [Boards build prerequisites](../Readme.md) and Python 3.12 or later. The examples assume Cargo's default target directory. On other platforms use `target/release/boards-ai` and `.venv/bin/python`. If you set `CARGO_TARGET_DIR`, adjust the runner path accordingly.

```powershell
cargo build --locked --release --features training --bin boards-ai
$runner = ".\target\release\boards-ai.exe"
python -m venv .venv
$python = ".\.venv\Scripts\python.exe"
& $python -m pip install --cache-dir .\checkpoints\.cache\pip -r training/requirements.txt
& $python -B training/test_training.py
$run = ".\checkpoints\go\trial"
& $python -B training/train.py --config training/go-run.json --run $run
```

To train Othello, use `--config training/othello-run.json` and a different run directory. The [tested Othello settings](othello-run.json) use Position and mobility as the first teacher and compare against it on 6×6, 8×8 and 8×10. Start with CPU. Pass `--device cuda` with a CUDA-enabled PyTorch installation to use a GPU for training and PyTorch self-play. Export checks and automatic promotion matches use CPU ONNX Runtime. No download of a trained model is required.

The [small Go run](go-run.json) starts with Score and atari and plays 32 games across [random rectangles](go.json) and the default 9×9 board. It replays every event in Rust, trains on verified decisions, evaluates held-out rows, exports a candidate and plays reversed pairs against two built-ins. Eight pairs are a smoke test. Use larger, independent samples to assess strength. See [measurements](Experiments.md).

One **iteration** covers self-play, training, evaluation and a promotion decision. The trainer saves the iteration even when the incumbent stays in place. See `i-000001/matches.json` for the scores and `i-000001/manifest.json` for the candidate and incumbent. The candidate can be opened in the browser under **AI → Local AI settings**. Use standard Go rules with the default 9×9 preset or the program `rectB(randInt(5, 7), randInt(5, 7));`.

## Convolutional Go

Use the [CNN starter](go-cnn-run.json) for 2D and 3D boards whose embedding is useful for play. It shares the [graph starter](go-run.json)'s Go observation, training sources and action format. The standard 9×9 preset and rectangles drawn from [go.json](go.json) both fit in a 9×9 box at unit scale. The example uses four residual blocks of width 32. See the [design and Goes measurements](../AI_Plan.md#convolutional-go-models).

```powershell
$cnn = ".\checkpoints\go\cnn"
& $python -B training/train.py --config training/go-cnn-run.json --run $cnn
```

Open `i-000001/candidate.onnx` from that run under **New game → Players → Browser checkpoints**. Choose standard Go on 9×9. Assign an AI seat and select **Neural network**. Deployment is identical for graph and convolutional models. The full [play instructions](../Readme.md#using-a-neural-model) also cover the server and terminal.

### Size a grid

The trainer needs a fixed box and an explicit network kind. To estimate the box from your Cleg program, use the [native runner](../src/ai/runner/grid.rs). It prints a JSON object suitable for the `grid` field. The first command below returns `{"connPx":0,"embedScale":2.0,"sideLens":[21,18]}`. The second takes per-axis maxima across seeds 0 through 127.

```powershell
& $runner grid public/board_presets/trihex_5.cleg --embed-scale 2
& $runner grid public/board_presets/rect_7_7_to_13_13.cleg --samples 128
```

- `sideLens` gives width, height and optionally depth, in the order of the original Cleg axes. Two entries select Conv2d. Three select Conv3d. For each coordinate, subtract the board minimum along that axis, multiply by `embedScale` (default 1) and round to the nearest integer, with ties rounded up. The camera and the view matrix have no effect.
- If two sites share a cell, try a larger scale and recalculate the box. Coincident sites cannot be separated this way. Allow room for every supported draw and alternative program. A sample can miss a larger or more crowded board. The runner checks each resolved game and reports failures. It never drops a vertex or replaces a failed draw.
- `connPx` defaults to 0. A positive integer p adds p² or p³ channels that draw connections at subpixel resolution, including across holes. Try 2 or 3 for graphs whose edges change between draws. Overlapping lines can lose information.
- Computation grows with the volume of the box. The static geometry buffer alone takes `4 × volume × (1 + p^dimension)` bytes per board and is limited to 256 MiB. Weights, activations and batched copies have separate costs. Reduce the volume, width, depth or batch size for large inputs. The graph network also handles sparse, higher-dimensional and coincident embeddings and sees the exact adjacency.

### Training orientations

Set `training.augmentGrid` to `true` to sample one orientation per optimizer batch. The CNN starter enables it. Omitting it leaves orientations unchanged. The sampled transformation can reflect any axis and exchange axes of equal length. A square allows eight orientations, a cube 48. The validity plane, vertex slots and edge subpixels move together. Original vertex IDs and training targets stay in game order. The run seed and global optimizer step determine the orientation, so resuming preserves the sequence. Validation and deployed models always use the original orientation.

### Train a 3D example

This example uses 24 vertices on a 3×4×2 board. Scale 2 gives a 5×7×3 grid. The eight edge channels use two subpixels along each axis. The output file can be used with the same Cleg program, `cublatB(3, 4, 2);`, and standard Go rules.

```powershell
New-Item -ItemType Directory -Force -Path checkpoints | Out-Null
$cfg = Get-Content training/go-cnn-run.json -Raw | ConvertFrom-Json
$game = Get-Content training/go.json -Raw | ConvertFrom-Json
$game.board.source = "cublatB(3, 4, 2);"
$cfg.sources = @(@{ recipe = $game })
$cfg.grid = @{ sideLens = @(5, 7, 3); embedScale = 2; connPx = 2 }
$path = Join-Path $PWD 'checkpoints/cube.json'
[IO.File]::WriteAllText($path, ($cfg | ConvertTo-Json -Depth 20), [Text.UTF8Encoding]::new($false))
& $python -B training/train.py --config $path --run checkpoints/cube
```

To compare architectures on identical data, use `--retrain` with a dataset snapshot from the other architecture and compatible game settings. Replay computes the new model's geometry from saved positions. The checkpoint includes the full grid descriptor.

## Continue, initialize or reuse data

```powershell
# Stop after three total committed iterations, including any already completed.
& $python -B training/train.py --run $run --resume --iterations 3 --workers 2 --games-per-worker 3

# Initialize compatible weights and start a fresh optimizer and data window.
& $python -B training/train.py --config training/go-run.json --run checkpoints/go/warm --warm-start "$run\i-000001\candidate.pt"

# Train a new learner from existing trajectories, without scheduling self-play.
& $python -B training/train.py --config training/go-run.json --run checkpoints/go/offline --retrain "$run\i-000001\dataset.json"
```

- **Resume** checks the pinned run configuration, program and runner digests, library versions, device and iteration checksums. Pass the original `--config` to compare it field by field. Omitting it uses the frozen settings. Worker count, concurrent games, batch size and the target iteration can change. Resume restores the live and averaged weights, optimizer, scheduler, sampler, random states and counters.
- **Recovery** starts from the last committed iteration. For the next iteration, it rechecks complete lines from interrupted attempts against the teacher, plan, indexed recipe and replay. A truncated final line is ignored. Only missing indices are scheduled. Invalid complete games stop the iteration and leave the offending shard and a diagnostic in `rejected.json`. Keep one writer per run directory.
- **Warm start** imports a `candidate.pt` with matching game, rules revision, encoder, layout, network and grid settings. The new run selects its own recipes and opening teacher. Use resume to continue an existing self-play lineage.
- **Retrain** accepts one or more raw JSONL files or dataset snapshots. Keep snapshots with their run's `data/games/` directory. The runner rebuilds observations and checks them against the learner. Snapshots retain their training and validation assignments. Conflicting assignments for the same group are rejected. Use raw JSONL to request a new split. The offline learner uses all supplied games, even when the self-play window is smaller. An empty, incompatible, duplicate or damaged source fails. Retraining has a single iteration and never starts self-play. Set `evaluation` to `null` to skip promotion matches too.

## Configure a run

Start from [go-run.json](go-run.json), [go-cnn-run.json](go-cnn-run.json) or [othello-run.json](othello-run.json). Paths to recipes are relative to the settings file. The expanded settings and model specification are saved in `run.json`. Each source can contain a fixed Boards configuration, a saved game with a selected head or a board generator recipe. A program, the board produced by running it and a model's supported programs have different roles.

| Field | Effect |
| --- | --- |
| `seed` | Unsigned 64-bit seed. Task index, split and stream name determine each random stream independently of scheduling. |
| `sources` | Each entry has a `recipe` object or filename and an optional positive integer `weight`. Weights define a repeating schedule. Weights 2 and 1 give the first source two games and the second one game per cycle. |
| `alternatives` | Additional recipe objects or filenames explicitly accepted by the model. These supply no training games. |
| `encoder` | Registered Rust encoder. Both Go networks use `go-graph-v1`, which encodes observations in vertex order. Othello uses `othello-v1`. All sources and alternatives must have compatible ordered channel layouts. |
| `network` | `residual-graph-v1` takes `width` and `layers`. `residual-cnn-v1` defaults to `width` 64, `layers` equal to the longest side and `kernelSize` 3 (odd and at least 3). `pointwise-v1` takes `width` and requires a single value and a single extra action. |
| `grid` | Required for CNNs only. See [Size a grid](#size-a-grid) for `sideLens`, `embedScale` and `connPx`. |
| `search` | Start with a registered search `teacher`. Set `games`, full `visits`, optional `cheapProbability`, `cheapVisits`, random `opening` length and `maxEvents` safety limit. A promoted network teaches subsequent iterations. |
| `training` | `steps` and `batch` count optimizer steps and sampled decisions per step. `windowGames` bounds the replay window. `samplesPerFresh` limits optimizer rows per new training row in that window. |
| `evaluation` | Set `pairs`, `visits`, optional `ms` for a second comparison, `opening`, a map of `opponents` to thresholds and the `incumbent` threshold. Set the entire section to `null` for training without automatic promotion, including multiplayer Go. |

Games are split before sampling. The default `splitBy` is `game` with `validation` 0.15. All decisions from a game and every prefix of a decision stay together. Recorded starts from the same saved tree stay in the same group, including when the chosen head changes. Choose `topology` to hold out boards. Transposed ordinary rectangles share a group. Other graphs use ordered adjacency, which does not identify arbitrary relabelings. Supply enough groups for both training and validation. A fixed board by itself needs the game split.

The sampler draws a family, a game and a decision. Family weights are equal by default. For a 3-to-1 training ratio set `"familyWeights": {"0": 3, "1": 1}` in `training`. These weights are independent of the iteration quotas. Each decision divides its loss weight among its genuine choices. The trainer uses adjusted visits by default. `rawVisits` switches to unpruned visits. `surprise` adds weighting from divergence against a frozen copy of the network. `ownership` sets the auxiliary loss coefficient. `learningRate`, `decay`, `averageDecay` and `cacheMiB` control AdamW, per-iteration learning rate decay, weight averaging and the data cache.

For each comparison, the candidate plays both seats on the same setup and opening. Its score is wins plus half the draws divided by games. Each pair average is one observation. The optional `confidencePenalty` multiplies the paired standard error and subtracts that amount before checking the threshold. Every configured comparison must pass. A failed comparison keeps the incumbent. A completed iteration always preserves its candidate and training state.

### Train on Cleg presets

This example samples 30 games from each of three existing [Cleg programs](../public/board_presets/). It reuses the Go rules and training defaults from the first run. It embeds the programs in the settings file so you can move that file or edit a preset later without changing a run in progress.

```powershell
New-Item -ItemType Directory -Force -Path checkpoints | Out-Null
$cfg = Get-Content training/go-run.json -Raw | ConvertFrom-Json
$presets = 'rect_7_7_to_13_13', 'decorated_rect_13_13_0.3', 'randConnBishopOrtho_rect_13_13_0.1'
$cfg.sources = @(foreach ($name in $presets) {
  $game = Get-Content training/go.json -Raw | ConvertFrom-Json
  $game.board.source = [IO.File]::ReadAllText((Join-Path $PWD "public/board_presets/$name.cleg")).Trim()
  @{ recipe = $game }
})
$cfg.search.games = 90
$cfg.training.splitBy = 'topology'
$path = Join-Path $PWD 'checkpoints/graphs.json'
[IO.File]::WriteAllText($path, ($cfg | ConvertTo-Json -Depth 12), [Text.UTF8Encoding]::new($false))
& $python -B training/train.py --config $path --run checkpoints/graphs
```

This model will accept new seeds of those programs. To also accept a particular fixed board, include its recipe in `alternatives`. For example, a random rectangle can generate a 9×9 result, but a fixed 9×9 constructor is a different program. See [the topology experiment](Experiments.md#training-on-generated-graphs) for the settings of a longer run.

## Run the native tools directly

```powershell
$lab = ".\checkpoints\manual"
New-Item -ItemType Directory -Force -Path $lab | Out-Null
& $runner describe --config training/go.json --encoder go-graph-v1
$info = & $runner inspect "$run\i-000001\candidate.onnx" | ConvertFrom-Json
$info.spec.gameConfigs | ConvertTo-Json -Depth 20
& $runner selfplay --config training/go.json --model score-atari --games 8 --visits 48 --seed 431 --output "$lab\games.jsonl"
& $runner replay --input "$lab\games.jsonl"
& $runner replay --input "$lab\games.jsonl" --audit training/go.json
& $runner replay --input "$lab\games.jsonl" --extract 0 "$lab\review.json"
& $runner selfplay --config "$lab\review.json" --branch 3 --games 4 --output "$lab\branches.jsonl"
& $runner selfplay --config training/go.json --python $python --model "$run\i-000001\candidate.pt" --games 12 --workers 2 --games-per-worker 3 --batch-size 6 --output "$lab\network.jsonl"
& $runner match --config training/go.json --python $python --model "$run\i-000001\candidate.onnx" --against score-atari --visits 64 --games 60 --opening 4 --output "$lab\match.jsonl"
& $python -B training/evaluate.py "$lab\match.jsonl"
```

`describe` prints the required input and output layout for a configuration. `inspect` uses the application’s model reader and prints the content ID, matching keys, network and supported configurations without running inference. Cleg sources appear as normalized token sequences.

Runner outputs are created exclusively. Choose new names when repeating a command. Use `--run` and `--start-index` or sorted `--indices` to give independently recorded self-play tasks unique IDs. The default split names are `train` and `match`. For equal-time matches replace `--visits` with `--ms`. Match game counts and starting indices must be even. Use `--opening 0` to let players act from the start.

- A fixed input is a full game configuration. A saved game uses the selected head, or a node specified by `--branch`. This restores the actual path, including chance, automatic moves and repetition history. Earlier moves receive no new targets. All current games can play with their [registered built-ins](../Readme.md#built-in-evaluators). Direct players generate no search targets. The `--sizes 6,8,6x8` shortcut is specific to Othello.
- [Generated inputs](go.json) use a Cleg board with `"sampling": "per-game"` or `"sampling": "fixed"` plus a 32-bit `seed`. For Quantum Go supply its ordinary configuration fields under `rules`, excluding the board and game ID. For Dots and Boxes use `"rules": {"selector": "(all quad)"}`. For graph Chess and Amazons use their graph settings and optionally `"randomized": true`. A separate stream controls opening or face generation. A failed setup reports the task and seed.
- **Replay** verifies masks, selected paths, visits, actors, chance outcomes, positions and terminal supervision. The saved board and events are sufficient. `--audit` also reruns the recipe. `--features` emits re-encoded observations, optionally with `--encoder ID` or `--learner run.json`. `--extract` writes a normal game JSON file for the Boards UI.
- **Batching** uses `--workers` native threads with `--games-per-worker` independent games each. A game awaits one evaluation at a time. `--batch-size` limits positions, `--batch-mib` limits packed input payload and `--cache-mib` budgets prediction caching. The default `--wait-us 0` takes all ready inputs without an intentional delay. Start small. Keep total AI parallelism on this laptop [below 16](../Architecture.md#contract-checks), including library threads.
- **Metrics** include actual forwards, evaluated positions, cache hits, merged requests, peak batch size, aggregate queue and forward microseconds, elapsed playing time, visit counts, and decision latency. Total elapsed time also includes loading the model. Stochastic search can amplify small numerical differences between devices and runtimes. Compare predictions with tolerances. Replay stored events when exact outcomes matter.

## Publish a promoted export

The files under `checkpoints/` and `models/` stay inside Boards and out of Git. Keep `state.pt` for resume, `candidate.pt` for native self-play, and `candidate.onnx` for interactive inference. The ONNX file contains its metadata and weights. It has no companion files.

```powershell
$latest = Get-Content "$run\latest.json" -Raw | ConvertFrom-Json
$dir = "i-{0:D6}" -f $latest.iteration
$manifest = Get-Content "$run\$dir\manifest.json" -Raw | ConvertFrom-Json
if ($manifest.incumbent) {
  $source = Join-Path $run ($manifest.incumbent.directory + "\candidate.onnx")
  if ((Get-FileHash -LiteralPath $source -Algorithm SHA256).Hash -ne $manifest.incumbent.onnx) { throw "Unexpected model digest" }
  New-Item -ItemType Directory -Force -Path models/go | Out-Null
  Copy-Item -LiteralPath $source -Destination ("models/go/" + $manifest.incumbent.onnx + ".onnx")
}
```

Use `models/othello/` for Othello. A descriptive filename is fine too. Restart the server or terminal after installing files. Browser players can select the export directly. Matching uses the game contract and content ID. The model file stays on the host running inference.
