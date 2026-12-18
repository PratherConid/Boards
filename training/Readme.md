# Self-play and training

Use [the play instructions](../Readme.md#using-a-neural-model) if you already have a Boards ONNX model. Python is needed for training and native neural self-play. Browser, terminal and server play use the exported model directly.

[Rust](../src/ai/runner/) owns game generation, rule history, search, legal actions, visit targets and replay. A [Python worker](serve.py) runs a single batched forward pass for all the positions in each request. Self-play loads PyTorch weights into the [same network](architectures.py) that the optimizer trains. Promotion matches load the ONNX export. See [the inference contract](../Architecture.md#the-inference-contract), [measured results](Experiments.md) and [open issues](../Issues.md#ai-search-and-training).

[First run](#first-run) · [CNNs](#convolutional-go) · [Run files](#run-files-and-recovery) · [Settings](#configure-a-run) · [Native commands](#run-the-native-tools-directly) · [Deployment](#publish-a-promoted-export) · [Reference checks](#reference-checks)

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

### Choose a network

| Task | Starting point | What to check |
| --- | --- | --- |
| Go on arbitrary graphs | [Graph model](go-run.json) | Uses exact adjacency. Supports disconnected, high-dimensional and irregular boards without a fixed grid. |
| Go on a useful 2D or 3D embedding | [CNN](go-cnn-run.json) | Choose a grid and scale covering every supported program. Increasing resolution also increases memory and computation. |
| Othello | [Pointwise model](othello-run.json) | Uses relative disc and board features and a value for the acting player. A terminal starting board contributes no decisions. |

Othello can also use the graph or CNN architectures. Keep the Othello encoder and recipes, choose the corresponding `network` settings, and supply a `grid` covering your boards for a CNN. Othello has no ownership labels, so keep `training.ownership` at zero.

The two Go starters use alternating seats, one color each, optional pass, area scoring, situational superko, no suicide and komi `[0, 7.5]`. The same encoder also supports [multiplayer Go](Experiments.md#multiplayer-go-and-deployment), multiple color choices and finite budgets. For more than two seats set `evaluation` to `null`. Automatic comparisons require two seats. The other seven games support search and replay with their built-in evaluators.

## Convolutional Go

Use the [CNN starter](go-cnn-run.json) for 2D and 3D boards whose embedding is useful for play. It shares the [graph starter](go-run.json)'s Go observation, training sources and action format. The standard 9×9 preset and rectangles drawn from [go.json](go.json) both fit in a 9×9 box at unit scale. The example uses four residual blocks of width 32. See [network architecture](../Architecture.md#neural-networks) and [Goes measurements](#goes-cnn-measurements).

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

For a mixture, take the largest required length **on each axis** over all programs and draws. All inputs to one CNN need the same dimension. For example, the [lattice experiment](Experiments.md#floating-point-lattices-and-spatial-graphs) trained one network on `trihexB(5)`, `twsqB(7,7,2)` and `triB(9)` with a 33×33 grid, scale 2 and four edge channels. The validity channel distinguishes a missing vertex from a legal empty intersection.

| Preset | Vertices | Excess vertices sharing cells at scale 1 | Smallest box at scale 2 |
| --- | ---: | ---: | --- |
| `rect_9_9` | 81 | 0 | 17×17 |
| `trihex_5` | 91 | 9 | 21×18 |
| `twsq_7_7_2` | 196 | 16 | 33×33 |

At seed zero, 40 of 66 two- or three-dimensional presets fit without collisions at scale 1 and all 66 did at scale 2. The other five presets were four-dimensional. At scale 2, the median grid occupied 4.26 cells per vertex in 2D and 19.55 in 3D, reaching 156 in the sparsest case. A successful sample cannot guarantee the next draw will fit.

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

## Run files and recovery

Run artifacts stay under the repository root in ignored directories. Each run has its own ID even when the recipe and seed are identical. The current formats are `boards-run-v2`, `boards-dataset-v2` and `boards-selfplay-v2`. Start a fresh run after upgrading from v1. The ONNX model format remains `boards-model-v1`. The directory names below follow the first example.

| Under `checkpoints/go/trial/` | Purpose |
| --- | --- |
| `run.json` | Expanded settings, model specification, random stream version, source and dependency versions, seed, run ID and any warm-start or offline inputs. |
| `recipes.json`, `model-configs.json` | Scheduled training sources and the full set of supported sources including alternatives, respectively. |
| `evaluation.json` | When evaluation is enabled, the source quotas for a complete paired comparison. |
| `data/games/`, `data/features/` | Immutable raw records addressed by digest and derived feature files. Each game stores its topology once. |
| `i-000001/collection.json`, `i-000001/dataset.json` | Pinned teacher and iteration identity, then the replay window, per-game digests, split assignments and fresh-data summary. |
| `i-000001/state.pt`, `i-000001/metrics.json` | Optimizer, schedule, sampler, random state, live and averaged weights, counters and measurements. |
| `i-000001/candidate.pt`, `i-000001/candidate.onnx` | PyTorch self-play weights and the portable inference graph. Their file digests differ. |
| `i-000001/matches.json`, `i-000001/manifest.json` | Comparison results, file hashes, candidate and incumbent identities and promotion decision. |
| `latest.json` | Number and manifest digest of the last committed iteration. The incumbent can come from an older iteration. |

The [initializer](run_state.py) checks the network, teacher and opponents in a staging directory before publishing a new run. The [run store](run_store.py) commits the iteration manifest before atomically replacing the pointer. Successful commits retire collection scratch files. Keep the raw games for retained snapshots. Missing feature files are regenerated on demand from verified records, and a digest mismatch stops training. A raw record can outlive its encoder, and offline retraining rebuilds the features for the new learner. Only [published ONNX files](#publish-a-promoted-export) belong under `models/<game>/`.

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
| `search` | Start with a registered search `teacher`. Set `games`, full `visits`, optional `cheapProbability`, `cheapVisits`, random `opening` length and `maxEvents` safety limit. Choose `teacherPolicy` as described below. |
| `training` | `steps` and `batch` count optimizer steps and sampled decisions per step. `windowGames` bounds the training games in the replay window. `samplesPerFresh` limits optimizer rows per new training row in that window. |
| `evaluation` | Set `pairs`, `visits`, optional `ms` for a second comparison, `opening`, a map of `opponents` to thresholds and the `incumbent` threshold. Set the entire section to `null` for training without automatic promotion, including multiplayer Go. |

### Choose the self-play teacher

`search.teacher` selects the starting evaluator. `default` resolves separately for each setup. The runner rejects direct players as training teachers because they produce no search targets. Choose `search.teacherPolicy` independently of deployment.

| Policy | Teacher after the first iteration |
| --- | --- |
| `fixed` | Continue with the starting evaluator. |
| `latest` | Use the most recently committed candidate even if it lost a match. This is the default with `evaluation: null`. |
| `promoted` | Use the incumbent, or the starting evaluator until the first promotion. This is the default with evaluation enabled. |

The optimizer always resumes from the most recently committed training state. Changing the teacher policy requires a new run. Each collection pins the requested teacher and weight digest, and each game records the resolved player, seat map and search parameters.

### How training examples are formed

1. The [runner](../src/ai/runner/play.rs) schedules whole games and fixes the teacher for the iteration. A direct player such as Random no-eye-fill can serve as an opponent but supplies no visit distribution.
2. Training mixes 20% Dirichlet noise into root priors. Early self-play samples complete moves by visit count, then chooses the leading candidate once the ply reaches half the vertex count rounded down. Opening moves, forced moves, recovery, chance events and cheap searches stay in the [record](../Architecture.md#self-play-records-and-replay) without policy targets.
3. At each genuine choice along the selected path, [Rust](../src/ai/runner/targets.rs) records legal actions and raw and adjusted visits. It subtracts forced exploration from lower-visit actions at the root. A legal action can have zero target mass. One search budget covers the full decision, so later choices may have much less evidence. In a three-seat run at 16 visits, median counts were 17 at the root including reuse and 3 at the color choice.
4. The [objective](batches.py) combines masked policy cross-entropy, mean squared error across utility channels and optional ownership cross-entropy averaged over real vertices. Each decision divides its weight equally among trained prefixes. Go targets use stable seat order. A sole winner receives +1, tied leaders 0 and other seats −1. A draw gives everyone 0. Othello uses the acting seat's scalar.
5. Go ownership labels distinguish neutral sites, stones by color and empty territory by color. For C colors the auxiliary head has `2C + 1` classes. The starters use weight 0.2. Missing labels are ignored. The [export](portable.py) emits site logits, extra action logits and utilities only.

### Sampling and validation

Games are split before sampling. The default `splitBy` is `game` with `validation` 0.15. All decisions from a game and every prefix of a decision stay together. Recorded starts from the same saved tree stay in the same group, including when the chosen head changes. Choose `topology` to hold out boards. Transposed ordinary rectangles share a group. Other graphs use ordered adjacency, which does not identify arbitrary relabelings. Supply enough groups for both training and validation. For a single fixed board, use the game split to get a validation set. Set `validation` to 0 to train without creating new held-out groups. Previously held-out games in imported snapshots remain held out. A run with no validation decisions reports no validation metrics.

The trainer keeps up to `windowGames` training games and a separate validation window of up to `max(1, round(windowGames × validation))` games. Offline imports use all supplied games and assign family numbers in sorted order of recipe digest. The snapshot preserves the original source numbers for audits.

The sampler draws a family, a game and a decision. Family weights are equal by default. For a 3-to-1 training ratio set `"familyWeights": {"0": 3, "1": 1}` in `training`. These weights are independent of the iteration quotas. The trainer uses adjusted visits by default. `rawVisits` switches to unpruned visits. `surprise` adds weighting from divergence against a frozen copy of the network. `ownership` sets the auxiliary loss coefficient. `learningRate`, `decay`, `averageDecay` and `cacheMiB` control AdamW, per-iteration learning rate decay, weight averaging and the data cache. The optimizer stops at the step limit or the sample cap, which is based on fresh training rows still in the replay window. [Validation](optimizer.py) reports losses overall and by family, vertex count and prefix length.

By default, evaluation divides the pairs evenly across the sources, assigning any remainder in source order. Training weights do not affect this schedule. Set `evaluation.pairsBySource` to an explicit array such as `[4, 2, 2]` for eight pairs over three sources. Every source needs at least one pair. Set `evaluation.reuseOpenings` to false to advance the match seed each iteration. It defaults to true.

For each comparison, the candidate plays both seats on the same setup and opening. Its score is wins plus half the draws divided by games. Each pair average is one observation. The optional `confidencePenalty` multiplies the paired standard error and subtracts that amount before checking the threshold. Every configured comparison must pass. A failed comparison keeps the incumbent. A completed iteration always preserves its candidate and training state.

[Promotion](promotion.py) uses the overall score for each opponent and budget. Inspect the [per-family and per-seat results](evaluate.py) too. A model can pass overall while failing on one program. Reserve independent openings and, when relevant, whole programs for a final comparison with the model fixed. Compare both equal visits and equal time. Timing, batch composition and floating-point differences can change search paths even with the same seed. Use recorded events for exact replay.

An `alternatives` entry makes a configuration eligible without scheduling games from it. The exported `gameConfigs` combines both lists. To distinguish training sources from alternatives, check `run.json`. The [matcher](../Architecture.md#model-discovery-and-the-ui) checks rules and normalized Cleg tokens. The runner preflights fixed boards. For a per-game program it uses a sample to obtain the layout and checks [grid fit](#size-a-grid) on each actual draw.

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

`bind teacher` and `bind opponent` check registrations against the supplied recipes. Use `--model default`, an evaluator ID or a checkpoint path. `describe` prints the required input and output layout for a configuration. `inspect` uses the application’s model reader and prints the content ID, matching keys, network and supported configurations without running inference. Cleg sources appear as normalized token sequences.

Runner outputs are created exclusively. Choose new names when repeating a command. Use `--run` and `--start-index` or sorted `--indices` to give independently recorded self-play tasks unique IDs. The default split names are `train` and `match`. For equal-time matches replace `--visits` with `--ms`. The runner gives each worker one timed game and still batches across workers. Match game counts and starting indices must be even. Use `--opening 0` to let players act from the start.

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
  $source = Join-Path $run ("i-{0:D6}\candidate.onnx" -f $manifest.incumbent.iteration)
  if ((Get-FileHash -LiteralPath $source -Algorithm SHA256).Hash -ne $manifest.incumbent.onnx) { throw "Unexpected model digest" }
  New-Item -ItemType Directory -Force -Path models/go | Out-Null
  Copy-Item -LiteralPath $source -Destination ("models/go/" + $manifest.incumbent.onnx + ".onnx")
}
```

Use `models/othello/` for Othello. A descriptive filename is fine too. Restart the server or terminal after installing files. Browser players can select the export directly. Matching uses the game contract and content ID. The model file stays on the host running inference.

## Reference checks

These measurements explain the choices above. The [Boards experiment log](Experiments.md) covers training runs, independent matches and deployment. The Goes comparisons below use pinned revisions and separate hardware.

### Game quotas and training examples

Equal numbers of games can yield very different numbers of examples. In a 400-game CPU run with [standard Go](../src/games/go/config.ts), one worker and Score and atari, each family had 40 setups under each schedule. For index `j = 0…39`, the Cleg seed was `j + 1` and the runner seed was `3091 + 991 × j`. Full search used 600 visits. Mixed search used 100 visits with probability 0.75 and 600 otherwise, retaining only full searches.

| Board family | Distinct boards | Rows per game, full / mixed | Seconds per game, full / mixed | Rows per second, full / mixed |
| --- | ---: | ---: | ---: | ---: |
| 9×9 | 1 | 113 / 32 | 0.93 / 0.36 | 121 / 87 |
| [Random rectangles](../public/board_presets/rect_7_7_to_13_13.cleg) | 25 | 154 / 43 | 1.56 / 0.60 | 99 / 71 |
| 13×13 | 1 | 268 / 77 | 3.85 / 1.50 | 70 / 52 |
| [Two linked layers](../public/board_presets/randConnBishopOrtho_rect_13_13_0.1.cleg) | 40 | 594 / 148 | 17.15 / 5.98 | 35 / 25 |
| 19×19 | 1 | 623 / 161 | 19.07 / 6.86 | 33 / 24 |

All 400 games ended by passes. Replay verified 88,515 examples in about 124 MB of raw JSONL. Times exclude replay. The two largest families contributed 48,674 of 70,062 full-search rows (69%) from 40% of the games. Cheap search yielded more games and fewer retained rows per second in every family. Set game quotas and family sampling weights independently.

### Seeds, matching and replay

The following checks used [Goes revision 515d8d0](https://github.com/PratherConid/Goes/blob/515d8d00ff6efa280737ee9cd841b2baeb34ecd7/ai/Readme.md).

- **Board diversity.** The [Goes workers](https://github.com/PratherConid/Goes/blob/515d8d00ff6efa280737ee9cd841b2baeb34ecd7/ai/src/training/self_play.cpp#L182-L265) reused one board per worker. On `rectB(randInt(4, 6), randInt(4, 6))`, two workers played 24 games on just two seeds, 14 and 10 games each. Resume drew two new seeds. In a [paired match](https://github.com/PratherConid/Goes/blob/515d8d00ff6efa280737ee9cd841b2baeb34ecd7/ai/src/match.cpp#L329-L340), switching from one to two workers preserved all eight setups but changed all 16 move sequences. Boards assigns random streams by task and holds the setup fixed across a pair.
- **Teacher identity.** Goes [can pause an unfinished game](https://github.com/PratherConid/Goes/blob/515d8d00ff6efa280737ee9cd841b2baeb34ecd7/ai/src/training/self_play.cpp#L216-L290) and finish it under later weights. Its [trajectory](https://github.com/PratherConid/Goes/blob/515d8d00ff6efa280737ee9cd841b2baeb34ecd7/ai/src/train.cpp#L873-L904) names the finishing model. A [sampled ply cap](https://github.com/PratherConid/Goes/blob/515d8d00ff6efa280737ee9cd841b2baeb34ecd7/ai/src/training/self_play.cpp#L259-L290) can also differ from the configured one. Boards pins the teacher, saves the effective setup and records each chance outcome.
- **Retraining.** [Goes looked up trajectories by architecture](https://github.com/PratherConid/Goes/blob/515d8d00ff6efa280737ee9cd841b2baeb34ecd7/ai/src/train.cpp#L817-L842). Reusing recorded GNN games for another GNN succeeded, but requesting a CNN on the same data began fresh play. Boards reads explicit data paths and fails on empty or incompatible inputs.
- **Budget compatibility.** For a 9×9 Go model, reformatting the program preserved both [weak matching](https://github.com/PratherConid/Goes/blob/515d8d00ff6efa280737ee9cd841b2baeb34ecd7/ai/src/game/game_config.cpp#L11-L60) and [resume compatibility](https://github.com/PratherConid/Goes/blob/515d8d00ff6efa280737ee9cd841b2baeb34ecd7/ai/src/train.cpp#L481-L498). Changing komi, scoring or suicide broke both. Changing the first global placement limit from 3 to 7 passed weak matching, although the [derived input width](https://github.com/PratherConid/Goes/blob/515d8d00ff6efa280737ee9cd841b2baeb34ecd7/ai/src/model/input_descr.cpp#L14-L66) changed from 20 to 21. With the saved descriptor, [two budget channels](https://github.com/PratherConid/Goes/blob/515d8d00ff6efa280737ee9cd841b2baeb34ecd7/ai/src/model/features.cpp#L236-L245) encoded 2, 3 and 7 remaining placements identically. Boards compares the limit itself.

For each preset below, ordered adjacency agreed between the Goes C++ and Boards Rust evaluators at seeds 0–255. These 768 comparisons did not check coordinates.

| [Boards preset](../public/board_presets/) | Distinct vertex counts | Distinct ordered adjacency lists |
| --- | ---: | ---: |
| [Random rectangle](../public/board_presets/rect_7_7_to_13_13.cleg) | 28 | 49 |
| [Two layers with random links](../public/board_presets/randConnBishopOrtho_rect_13_13_0.1.cleg) | 1 | 256 |
| [Decorated rectangle](../public/board_presets/decorated_rect_13_13_0.3.cleg) | 1 | 256 |

When seeds 0–199 formed the training set, **54 of 56** remaining rectangle draws repeated training boards. Neither of the other programs repeated a board in that split. A new seed alone is a weak test of generalization.

### Replay regression cases

These earlier Boards checks explain the [record and replay requirements](../Architecture.md#self-play-records-and-replay).

- **Scheduling.** At revision `48c88e8`, one and two CPU workers produced identical records when sorted by game index. The comparison covered Go, Quantum Go and Chess at 16 visits and seed 2301. A separate 24-game Othello comparison produced the same 923 examples with one worker, two workers and shared batched inference. Four 2×2 games ended at startup and contributed no examples.
- **Selection order.** Across 120 records covering all nine games, 21,556 examples decoded into 20,140 decision paths. All matched their recorded moves. Re-encoding the moves changed the order on 89 Dots and Boxes paths and 134 Quantum Go paths. The [Rust regression tests](../src/ai/runner/tests.rs) reject mismatched selections, substituted drafts, duplicate examples, incomplete masks, illegal actions, invalid chance outcomes and incorrect values.
- **Pending placements.** In 32 three-seat Quantum Go games with owner resolution and retry enabled, the displayed ply lagged the rule ply by one for all 656 owner choices. Another 32 games with random resolution produced 777 chance events in chains of up to five, with no policy targets for those events. Use the parent event index and rule ply when checking a decision.

### Goes CNN measurements

The [Goes CNN2D](https://github.com/PratherConid/Goes/blob/d6cc22a938b42d8e6c9257def534f68a9b5e13b1/ai/src/model/cnn2d.cpp#L6-L80) and [CNN3D](https://github.com/PratherConid/Goes/blob/d6cc22a938b42d8e6c9257def534f68a9b5e13b1/ai/src/model/cnn3d.cpp#L6-L72) implementations at [revision d6cc22a](https://github.com/PratherConid/Goes/blob/d6cc22a938b42d8e6c9257def534f68a9b5e13b1/ai/Readme.md) informed [Boards’ residual stack](../Architecture.md#neural-networks). Goes [selects an architecture and initial bounds](https://github.com/PratherConid/Goes/blob/d6cc22a938b42d8e6c9257def534f68a9b5e13b1/ai/src/train.cpp#L282-L350) from a reference draw. It saves [the grid descriptor](https://github.com/PratherConid/Goes/blob/d6cc22a938b42d8e6c9257def534f68a9b5e13b1/ai/src/model/model_config.cpp#L6-L60) and [stores per-vertex rows](https://github.com/PratherConid/Goes/blob/d6cc22a938b42d8e6c9257def534f68a9b5e13b1/ai/src/training/replay_buffer.cpp#L57-L82) until batching. Its [triangular lattice](https://github.com/PratherConid/Goes/blob/d6cc22a938b42d8e6c9257def534f68a9b5e13b1/ai/src/game/board_config.cpp#L1506-L1538) uses integer axial coordinates. Boards translates the existing Cleg embedding before rounding. The scale-1 grid sizes below are specific to Goes.

- **Padding.** The [Goes heads](https://github.com/PratherConid/Goes/blob/d6cc22a938b42d8e6c9257def534f68a9b5e13b1/ai/src/model/heads.cpp#L4-L57) pool over the full box. With identical weights, nine blocks of width 16 and a 5×5 board with three constant channels, changing the box from 9×5 to 9×9 changed pass probability from 0.017994 to 0.017688 and first-rank probability from 0.470072 to 0.466888. Adding another sample in the same box changed the first policy by less than 6×10⁻⁹. Boards masks holes during pooling. Convolutions still propagate signals through them.
- **Connections.** For three collinear sites, the [edge images](https://github.com/PratherConid/Goes/blob/d6cc22a938b42d8e6c9257def534f68a9b5e13b1/ai/src/model/features.cpp#L133-L220) for edge sets {01,12} and {02,12} agreed at subpixel sides 1, 2 and 3. In contrast, 128 seeds of the two-layer program above had identical coordinates and 128 different edge sets. Choose a graph model when exact adjacency matters.
- **Concurrency.** One variable-rectangle run generated 385 games on 64 seeds with 2–13 games per seed and 24 vertex counts. The [inference thread](https://github.com/PratherConid/Goes/blob/d6cc22a938b42d8e6c9257def534f68a9b5e13b1/ai/src/mcts/nn_server.cpp#L24-L81) drains pending requests immediately. Increasing the batch cap without more active games had little effect beyond 32 in the 9×9 run.

The Goes trainer ran on one RTX 5090 with one inference thread, width 64, kernel side 3, 16 visits, no cheap search and a two-plies-per-vertex cap. Each iteration targeted twice the number of active games. Rates divide neural evaluations by [reported self-play time](https://github.com/PratherConid/Goes/blob/d6cc22a938b42d8e6c9257def534f68a9b5e13b1/ai/src/train.cpp#L870-L911) across iterations two and three, including trajectory writes and excluding optimization and the uniform first iteration. Each run used fresh weights and games.

| Board | Grid | Active games | Batch cap | Mean batch | Neural positions/s |
| --- | --- | ---: | ---: | ---: | ---: |
| 9×9 | 9×9 | 64 | 1 | 1.00 | 1,021 |
| 9×9 | 9×9 | 64 | 8 | 8.00 | 7,069 |
| 9×9 | 9×9 | 64 | 32 | 31.45 | 19,014 |
| 9×9 | 9×9 | 64 | 64 | 31.56 | 19,385 |
| 9×9 | 9×9 | 128 | 64 | 63.82 | 31,017 |
| 9×9, scale 2 | 17×17 | 64 | 32 | 31.71 | 15,003 |
| Random sides 7–13 | 13×13 | 64 | 32 | 31.31 | 17,177 |
| Two layers | 13×13×2 | 64 | 32 | 28.66 | 7,793 |
| Two layers, 27 edge channels | 13×13×2 | 64 | 32 | 28.67 | 7,743 |
| 19×19 | 19×19 | 64 | 32 | 27.15 | 9,892 |
| 19×19 | 19×19 | 128 | 64 | 57.44 | 13,777 |
| `trihexB(5)`, scale 1 | 11×11 | 64 | 32 | 31.39 | 18,171 |
| `trihexB(5)`, scale 2 | 21×21 | 64 | 32 | 31.80 | 12,291 |

In Boards, an independent calculation from WebAssembly vertices agreed with the native sizing command across 71 presets and 128 draws each for 19 randomized presets. Eight 2D and 3D fixtures matched the reference edge pixels exactly in float32 at subpixel sides 1 through 4. The existing Go graph model reproduced all 72 indexed records across the CNN integration, including 7,116 plies and 7,080 training targets. See the [grid tests](../src/ai/grid/tests.rs), [training tests](test_training.py) and [Boards throughput measurements](Experiments.md#cnn-batch-throughput).
