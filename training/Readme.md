# Self-play and training

Use [the play instructions](../Readme.md#using-a-neural-model) if you already have a Boards ONNX model. Python is needed for training, native neural self-play and optional [native server inference](../Readme.md#server-gpu-inference). Browser, terminal and default server play use ONNX Runtime Web.

Start training with `boards-ai train`. The [Rust trainer](../src/ai/runner/training/mod.rs) owns configuration, generation, replay, sampling, validation, checkpoint publication and promotion. It keeps a [PyTorch learner](learn.py) alive across iterations for neural operations. Each [prediction worker](serve.py) runs one forward pass per inference batch. Self-play loads PyTorch weights into the [same network](architectures.py) that the optimizer trains. Promotion matches load the ONNX export. See [the inference contract](../Architecture.md#the-inference-contract) and [open issues](../Issues.md#ai-search-and-training).

[First run](#first-run) · [CNNs](#convolutional-go) · [Run files](#run-files-and-recovery) · [Settings](#configure-a-run) · [Native commands](#run-the-native-tools-directly) · [Deployment](#publish-an-export) · [KataGo benchmarks](#benchmark-go-checkpoints-against-katago)

## First run

Run these PowerShell commands from the repository root with the [Boards build prerequisites](../Readme.md) and Python 3.12 or later. The examples assume Cargo's default target directory. On other platforms use `target/release/boards-ai` and `.venv/bin/python`. If you set `CARGO_TARGET_DIR`, adjust the runner path accordingly.

```powershell
cargo build --locked --release --features training --bin boards-ai
$runner = ".\target\release\boards-ai.exe"
python -m venv .venv
$python = ".\.venv\Scripts\python.exe"
& $python -m pip install --cache-dir .\checkpoints\.cache\pip -r training/requirements.txt
& $python -B -m unittest discover -s training -p "test_*.py"
$run = ".\checkpoints\go\trial"
& $runner train --python $python --config training/go-run.json --run $run --min-rows 8 --games-per-iteration 2 --full-visits 4 --cheap-visits 1
```

To train Othello, use `--config training/othello-run.json` and a different run directory. The [Othello starter](othello-run.json) draws [width and height independently](#othello-dimensions) from a single source. It uses the latest candidate for self-play and disables [promotion matches](#paired-evaluation) by default.

To train one Go model across different seat counts, colors and schedules, see [Mixed Go rulesets](#mixed-go-rulesets).

Start with CPU. Pass `--device cuda` with a CUDA-enabled PyTorch installation to use a GPU for training and PyTorch self-play. Export checks and optional promotion matches use CPU ONNX Runtime. No download of a trained model is required. The tests check exported models against real replay data. With Node 24 and `npm ci` they also exercise the [WASM client](../src/ai/onnx-runtime.ts).

The command above targets two completed games in a smoke test on the [graph network](go-run.json) with an eight-row training threshold. For the full schedule, start a new run with a different directory and omit the four overrides after `--run $run`. All three Go starters target 500 completed games per iteration and hold out 5% of games that produce examples for [validation](#sampling-and-validation). They use uniform MCTS until a completed collection brings the total to at least 2,048 training rows, then train and switch to the latest candidate. Full searches use up to 600 visits. Cheap searches use 100 visits and occur with probability 0.75. They skip promotion matches.

The graph and standard CNN starters train on [random rectangles](go.json) with width and height drawn independently from 7 through 13. Their [matchers](#game-configuration-matchers) include the random program and all 49 fixed rectangles. The [mixed CNN](#mixed-go-rulesets) draws each side from 9 through 15 and includes Nice Drop boards.

Each game draws the two seats’ komi independently from a continuous uniform distribution between 0 and 10. The matchers accept any komi from 0 to 10 inclusive for each seat.

All three Go starters use [SGD with momentum](#optimizer) and batches of 128 sampled actions from a [growing replay window](#sampling-and-validation). Each iteration can draw up to four times the smaller of the fresh training row count and the window size. Each fit takes at most 3,906 steps at a constant learning rate.

An **iteration** collects [completed games](#choose-the-self-play-teacher) and commits the result. An optimizer update produces a new candidate. With evaluation enabled, the iteration’s `matches` array in `metrics.jsonl` records scores alongside the candidate and incumbent. When the sample allowance is zero, the trainer still commits the collection and sampler state. It skips evaluation and learning rate decay, keeps both model pointers and follows the [model saving schedule](#saving-models) if a trained candidate exists. [Inspect the coverage and limits](#sampling-and-validation) before increasing the iteration count.

### Command-line options

Run `& $runner --help` to list the [native commands](#run-the-native-tools-directly). Each command accepts `--help`, including `& $runner train --help` and `& $runner replay --help`. The [command definitions](../src/ai/runner/cli.rs) supply the help text and defaults.

`--python` selects the interpreter for the learner and any prediction workers. It defaults to `python` on PATH. The trainer reads [the run JSON](#configure-a-run) and applies explicit experiment flags before saving `run.json`. Resume reads that copy and accepts [runtime, search, replay window, optimization and model saving overrides](#continue-initialize-or-reuse-data). Offline training with `--retrain` or `--retrain-window` accepts encoder, value and [auxiliary target](#auxiliary-targets) options, including [future actions](#future-actions). It uses the policy probabilities saved by self-play. Its [utility settings](#game-utility) must match the recorded games. It rejects self-play overrides. See [inference workers and GPUs](#inference-workers-and-gpus) for execution settings shared by `train`, `selfplay` and `match`.

If you use [Goes](https://github.com/PratherConid/Goes/blob/c817ad98337f2106453feeec7073a69d37fb6736/ai/src/train.cpp#L101-L169), pay particular attention to the two batch sizes. The replay window controls have the same names in both trainers.

| Setting | Goes trainer | Boards trainer |
| --- | --- | --- |
| Data before the first update | `--min-rows` | [`--min-rows N`](#choose-the-self-play-teacher) or `training.minRows` |
| Completion target per iteration | `--games-per-iteration` | `--games-per-iteration` or `search.games` |
| Keep a model every N iterations | `--saves-every N` | [`--saves-every N`](#saving-models) or `training.savesEvery` (default 8) |
| Previous Go boards | `--past-occu N` | [`--past-occu N`](#go-occupancy-history) or `encoderOptions.pastOccu` |
| Previous Go actions | — | [`--past-action N`](#go-action-history) or `encoderOptions.pastAction` |
| Weight the current policy | — | `--policy-weight W` or `training.policyWeight` (default 1) |
| Predict subsequent search policies | — | [`--future-actions '[0.2,0.1]'`](#future-actions) or `training.auxiliaryTargets.futureActions` |
| Soften the current policy | — | [`--soft-policy-weight W`](#softened-policies) or `training.auxiliaryTargets.softPolicy` |
| Soften subsequent search policies | — | [`--soft-future-actions '[1.6,0.8]'`](#softened-policies) or `training.auxiliaryTargets.softFutureActions` |
| Order resigned Go seats | — | [`--punish-early-resign`](#game-utility) or `utility.punishEarlyResign` |
| Weight the Go score term | — | [`--score-utility-multiplier X`](#game-utility) or `utility.scoreUtilityMultiplier` (default 1) |
| Center part of the Go score term on the root lead | — | [`--dynamic-score-fraction X`](#score-center) or `search.utility.dynamicScoreFraction` (0 disables it) |
| Train direct score regression | — | [`--scalar-score-weight W`](#score-distribution) or `training.scalarScoreWeight` (default 0) |
| Train per-seat score distributions | — | [`--score-pdf W` and `--score-cdf W`](#score-distribution) or `training.scorePDF` and `training.scoreCDF` (default 0.02 each) |
| Go ply limit by board size | `--linear-move-bound MIN MAX` | [`--ply-bound-by-num-node MIN MAX`](#go-move-bounds) or `rules.moveBounds.plyBoundByNumNode` in the generator |
| Go vertex bound | `--n-bound N` | [`--n-bound N`](#go-vertex-bound) or `encoderOptions.nBound` |
| Full search budget | `--full-visits` | `--full-visits` or `search.visits` |
| PUCT exploration coefficient | `--c-puct` | [`--c-puct`](#puct-settings) or `search.puct.coefficient` |
| Concurrent games | `--gamegen-batch-size` | Up to `--workers` × `--games-per-worker` (default 1 game per worker) |
| Maximum inference batch | `--nn-max-batch` | `--batch-size` |
| Inference workers per network | `--nn-server-threads` | `--nn-server-threads` (default 1) |
| CUDA devices for inference | `--selfplay-gpus` | `--selfplay-gpus` with `--device cuda` |
| Optimizer | Adam | [`--optimizer sgd` or `--optimizer adamw`](#optimizer), or `training.optimizer` (default `sgd`) |
| Optimizer batch | `--batch-size` | `--training-batch` or `training.batch` |
| Learning rate | `--lr` | `--lr` or `training.learningRate` |
| Global gradient norm | Fixed at 1 | [`--gradient-clip COEFFICIENT` or `training.gradientClip`](#gradient-clipping) |
| Weight decay | `--l2` | `--weight-decay` or `training.weightDecay` (default 0.00003 for SGD, 0.005 for AdamW) |
| Bias decay | Shared with weights | `--bias-decay` or `training.biasDecay` (default 0) |
| Console detail | `--verbosity` | [`--verbosity N`](#monitor-training) |

**MCTS budgets apply to individual actions.** A Sabotago placement can require two independent searches, first for a site and then for a color. Each gets its own chance of a cheap search. An optional Finish is a choice. Forced selections, including a mandatory Finish, require no search.

Both `train` and `selfplay` default to a cheap-search probability of 0.75 and a cheap budget of 100 visits capped at the full budget. Override these with `--cheap-probability` and `--cheap-visits` or the training fields `search.cheapProbability` and `search.cheapVisits`. Explicit cheap budgets must fit within the full budget (`--full-visits` for training, `--visits` for standalone self-play). The Go starters and standalone `selfplay` default to 600 full visits, 100 cheap visits and a 100-visit minimum. Standalone `match` defaults to 64 visits per MCTS action or external engine move. Its `--ms` limit also applies per MCTS action. See [visit reduction and surprise sampling](#visit-reduction-and-surprise-sampling) for how budgets and training rows change during a game, [self-play exploration](#self-play-exploration) for root and move controls and [how training examples are formed](#how-training-examples-are-formed) for the saved policy and `--value-targets`.

### Monitor training

`boards-ai train` writes progress to stdout as it runs. Use `--verbosity 2 --progress-seconds 30` for a long run. Both settings apply to this invocation and can change on resume. Redirect stdout to a file under `checkpoints/` outside the run directory to keep the log. Errors and library warnings go to stderr.

| Verbosity | Output |
| --- | --- |
| `0` | Suppress progress. The trainer still writes the usual checkpoint and metrics files. |
| `1` (default) | Setup, checkpoint and resume information, the self-play schedule, each newly verified game, replay window, optimizer progress, validation when enabled and commits. |
| `2` or higher | Also show each model’s row count, batch count, mean batch size and total forward time, followed by each worker’s device, rows, batches and forward time. Uniform self-play uses no neural service. |

Game lines follow completion order. `task` identifies the scheduled game. `plies` counts completed moves and `rows` counts training examples before the validation split. Go reports `stones` and `territories` in stone color order starting at color 1. Othello reports `counts` in Black, White order. `winners` always lists the rules engine's zero-based seat indices. A tie for first in Go can list multiple seats. An Othello draw has `winners=[]`.

The self-play summary shows how many games finished, how many were already running (`carriedIn`) and how many remain live (`inProgress`). In `metrics.jsonl`, an attempt’s plies, searches, visits and inference include work on unfinished games. `samples` counts finalized rows from games that finished during that attempt. In `dataset.summary.events`, `reduced` counts full searches that spent fewer than the full budget, `cheapWithRows` counts selected cheap searches and `repeated` counts decisions selected more than once. A zero count can be absent.

If no game finishes for `--progress-seconds N` seconds (default 30), the trainer reports how many have finished. Recovered games count toward completion. Only games played since resuming contribute to the rate estimate. The optimizer reports after the first step, periodically at step boundaries and at completion. ETA applies to the current phase. Training can reach either the step limit or the row allowance first.

The reported `loss` adds `policy`, `pairwiseAheadLoss`, `scorePDF`, `scoreCDF`, `scoreMarginPDF`, `scoreMarginCDF`, `score`, weighted `ownership` and `auxiliaryLoss` when those terms apply. `auxiliaryLoss` is the sum of the optional direct utility loss, the [future action loss](#future-actions), the [softened policy losses](#softened-policies) and the [future board, temporal score and uncertainty losses](#auxiliary-targets). The running means use the same weights as `metrics.jsonl`. The commit line confirms the checkpoint is available for resume.

### Choose a network

| Task | Starting point | What to check |
| --- | --- | --- |
| Go on arbitrary graphs | [Graph model](go-run.json) | Uses exact adjacency. Supports disconnected, high-dimensional and irregular boards without a fixed grid. |
| Go on a useful 2D or 3D embedding | [CNN](go-cnn-run.json) | Choose a grid and scale covering every supported program. Increasing resolution also increases memory and computation. |
| Go with multiple rulesets | [Mixed CNN](go-mixed-run.json) | One grid and one model cover the [nine mixed variants](#mixed-go-rulesets), including three four-color schedules. |
| Othello | [Pointwise model](othello-run.json) | Uses relative disc and board features and a value for the acting player. A terminal starting board contributes no decisions. |

Othello can also use the graph or CNN architectures. Keep the Othello encoder and generator, choose the corresponding `network` settings, and supply a `grid` covering your boards for a CNN. Othello has no ownership labels, so its starter explicitly sets `training.ownership` to zero.

All Go starters use two seats and allow passing. Each game independently draws one of [five scoring rules](#go-scoring-and-capture-inputs), one of three ko rules and whether to allow suicide. Each of the 30 combinations has probability 1/30. The [ply limit](#go-move-bounds) uses a uniform multiplier of 2.5–3.5 for two or three colors and 4–6 for four colors.

The same encoder also supports multiplayer Go, multiple color choices and finite budgets. For more than two seats set `evaluation` to `null`. Automatic comparisons require two seats. The other seven games support search and replay with their built-in evaluators.

### Go vertex bound

Choose one positive `nBound` large enough for every board covered by the matcher. As in Goes, the [Go encoder](../Architecture.md#go-observations-and-history) uses its bit length for the number of liberty channels and divides group sizes by the bound. Boards also uses the bound to scale [optional capture counts](#go-scoring-and-capture-inputs). The run and each exported model store the resolved value. Smaller boards use the same channels and scale. Boards checks each actual draw against the bound.

- A CNN defaults to the product of its grid side lengths. The 13×13 Go CNN grid gives `nBound = 169` and the 15×15 mixed grid gives `nBound = 225`. Both use eight liberty channels.
- A fixed graph defaults to its vertex count. For a graph model with multiple sizes or per-game board sampling, set a shared bound explicitly. The [graph starter](go-run.json) uses 169 and follows [Goes’ graph defaults](https://github.com/PratherConid/Goes/blob/515d8d00ff6efa280737ee9cd841b2baeb34ecd7/ai/src/train.cpp#L51-L58) with nine message-passing blocks of width 128. To include 19×19, set `--n-bound 361` and add `rectB(19, 19);` to `gameConfigMatcher.board.cleg`. Add a corresponding source to train on it.

Each game checks the selected model when preparing its inputs. An oversized board stops that task and reports the task index, run seed and Cleg seed. Training never resamples a board to make it fit. Changing the bound rescales group sizes and any selected capture counts even when the channel count stays the same. Start a new run for a new bound. You can [replay raw games](#continue-initialize-or-reuse-data) with the new encoder.

### Go occupancy history

Go graph networks and CNNs use the current board by default. Add `--past-occu N` with a positive integer to include the last N completed plies. The equivalent top-level run setting is `"encoderOptions": {"pastOccu": 8}` for eight past boards. Omit the option to disable occupancy history.

```powershell
& $runner train --python $python --config training/go-run.json --run .\checkpoints\go\history --past-occu 8
```

The encoder reads newest first, counts passes and repeats the actual starting board when a game is shorter than N plies. A saved variation includes the path leading up to its starting node. Choosing a site before choosing a stone color leaves occupancy history unchanged. Each past board adds one channel per color plus empty. With ordinary two-color Go and `nBound = 169`, the vertex width is 14 by default and 38 with `--past-occu 8`. Games that offer multiple colors on a turn add one channel for the selected site. [Channel order and superko](../Architecture.md#go-observations-and-history)

### Go action history

Use `--past-action N` or `encoderOptions.pastAction` to give either Go network the last N [serialized actions](../Architecture.md#serialized-actions), newest first. N must be positive. Omit the option to disable it. You can combine both histories, for example `"encoderOptions": {"nBound": 169, "pastOccu": 2, "pastAction": 8}`.

```powershell
& $runner train --python $python --config training/go-cnn-run.json --run .\checkpoints\go\actions --past-action 8
```

Every Finish counts, including a forced Finish. A placement uses two slots, or three when the player explicitly chooses a color. A pass uses one. While choosing a color, the selected site is already the newest action. Earlier slots beyond the start of play are zero.

| Play so far | Most recent four actions, newest first |
| --- | --- |
| Place at A | Finish, A, —, — |
| Then pass | Finish, Finish, A, — |
| Then select B | B, Finish, Finish, A |
| Then choose color 2 and complete the move | Finish, stone 2, B, Finish |

Each slot adds one channel per vertex and a global bit for each color plus Finish. With ordinary two-color Go and `nBound = 169`, `--past-action 8` increases the vertex width from 14 to 22 and the global width from 15 to 39. At a turn boundary, `--past-action 1` can show only Finish or an empty history.

On 9×9, four ordinary placements fill eight action slots (672 additional floats). Four occupancy blocks use 972 additional floats and show the full board before each move. These counts measure stored features. The [graph network](networks.py) broadcasts global inputs to each vertex, so a smaller observation need not make inference faster.

The run and exported model store both history depths. Resume and warm start require them to match. To use different depths, create a new run and optionally [retrain from raw games](#continue-initialize-or-reuse-data). Boards reconstructs both inputs from saved events, including the path to a variation. Two compatible models can play each other with different depths.

## Convolutional Go

Use the [CNN starter](go-cnn-run.json) for 2D and 3D boards whose embedding is useful for play. It shares the [graph starter](go-run.json)'s Go observation, training sources and action format. Every rectangle drawn from [go.json](go.json) fits in the same 13×13 box at unit scale. See [network architecture](../Architecture.md#neural-networks).

The starter leaves `network.layers` unset so the number of residual blocks follows the longest grid side, as in [Goes 2D](https://github.com/PratherConid/Goes/blob/d6cc22a938b42d8e6c9257def534f68a9b5e13b1/ai/src/model/cnn2d.cpp#L6-L80) and [3D](https://github.com/PratherConid/Goes/blob/d6cc22a938b42d8e6c9257def534f68a9b5e13b1/ai/src/model/cnn3d.cpp#L6-L72). The 13×13 grid gives every draw 13 residual blocks of width 128. With the default kernels, the spatial path reaches the opposite corner of the largest board after six blocks.

```powershell
$cnn = ".\checkpoints\go\cnn"
& $runner train --python $python --config training/go-cnn-run.json --run $cnn
```

The `residual-cnn-v2` input layer combines a fixed 3×3 spatial convolution (3×3×3 in 3D) with a separate linear projection of global features.

Open **Games → Import AI resources → Import browser networks** and select `models/000001.onnx` from that run. Start a 9×9 Go game with both komi values in the 0–10 range. Under **Players**, assign an AI seat and select **Neural network**. Deployment is identical for graph and convolutional models. The full [play instructions](../Readme.md#using-a-neural-model) also cover the server and terminal.

### Policy head

The [graph](go-run.json) and [CNN](go-cnn-run.json) starters share a [policy head](policy.py). It combines local features with a summary of the whole board before scoring each vertex. The same summary scores extra actions such as choosing a stone color or finishing a move. Only real vertices contribute to the summary.

`network.policyChannels` sets the width of **each** of the two branches. It accepts any positive integer and defaults to one quarter of `width`, rounded to the nearest integer with ties up and a minimum of one. At width 128, the head uses 32 local and 32 pooled channels. The pooled channels yield 96 numbers per board from the mean, size-scaled mean and maximum. The policy keeps its own pooling even when `globalPoolingBlocks` is zero.

### Global pooling blocks

The [Go graph starter](go-run.json) uses global mean pooling in all nine [message-passing blocks](networks.py#L32). Each block supplies the board-wide mean to every vertex alongside its own features, its neighbors’ mean and its degree. The graph trunk has no pooling override.

The [Go CNN starter](go-cnn-run.json) uses the default pooling settings. Blocks **2, 5, 9 and 12** of its 13 residual blocks each use 32 channels for pooling and 96 for local patterns. Both settings below are optional fields of `network` for 2D and 3D CNNs.

- `globalPoolingBlocks` selects how many of the existing blocks pool. It defaults to one third of `layers`, rounded to the nearest integer. Set it to any integer from 0 through `layers`. Zero disables pooling in the residual stack. The output heads keep their own pooling.
- `globalPoolingChannels` selects how many intermediate channels each pooling block uses for its summary. It defaults to one quarter of `width`, rounded to the nearest integer with ties up and a minimum of one. When pooling is enabled, choose an integer from 1 through `width - 1` to leave room for local channels.

Boards divides the stack into equal intervals and selects the block at each midpoint. Ties go to the later block. For example, this configuration pools at blocks 2, 4, 7 and 9 of ten, with 12 pooled and 20 local channels.

```json
{
  "kind": "residual-cnn-v2",
  "width": 32,
  "layers": 10,
  "globalPoolingBlocks": 4,
  "globalPoolingChannels": 12
}
```

The resolved policy and trunk channel counts are stored in `run.json`, PyTorch checkpoints and ONNX metadata. Changing the policy head or pooling layout changes the weights. Start a new run or [retrain from recorded games](#continue-initialize-or-reuse-data).

### Size a grid

Choose a fixed box and an explicit network kind. The [grid command](../src/ai/runner/grid.rs) measures one board. The first example returns `{"connPx":0,"embedScale":2.0,"sideLens":[21,18]}`. The second measures the board generated by seed 127. A program that uses randomness requires `--seed`. Choose bounds from the program’s possible dimensions. A single measurement describes only that board.

```powershell
& $runner grid public/board_presets/trihex_5.cleg --embed-scale 2
& $runner grid public/board_presets/rect_7_7_to_13_13.cleg --seed 127
```

- `sideLens` gives width, height and optionally depth, in the order of the original Cleg axes. Two entries select Conv2d. Three select Conv3d. For each coordinate, subtract the board minimum along that axis, multiply by `embedScale` (default 1) and round to the nearest integer, with ties rounded up. The camera and the view matrix have no effect.
- If two sites share a cell, try a larger scale and recalculate the box. Coincident sites cannot be separated this way. Allow room for every supported draw and alternative program. A sample can miss a larger or more crowded board. The runner checks each resolved game and reports failures. It never drops a vertex or replaces a failed draw.
- `connPx` defaults to 0. A positive integer p adds p² or p³ channels that draw connections at subpixel resolution, including across holes. Try 2 or 3 for graphs whose edges change between draws. Overlapping lines can lose information.
- Computation grows with the volume of the box. The static geometry buffer alone takes `4 × volume × (1 + p^dimension)` bytes per board and is limited to 256 MiB. Weights, activations and batched copies have separate costs. Reduce the volume, width, depth or batch size for large inputs. The graph network also handles sparse, higher-dimensional and coincident embeddings and sees the exact adjacency.

For a mixture, take the largest required length **on each axis** over all programs and draws. All inputs to one CNN need the same dimension. The validity channel distinguishes a missing vertex from a legal empty intersection.

Each CNN checks the actual coordinates when preparing the game. A collision or out-of-bounds vertex fails the task. Two models in a match can have different grids. `metrics.jsonl` records occupied fractions and geometry bytes per row, per optimizer batch and per serving batch. These estimates exclude model activations and framework overhead.

### Grid augmentation

The [Go CNN starter](go-cnn-run.json) enables both options inside `training`. Each option defaults to `false` when omitted. Enabling either requires a CNN grid.

```json
{
  "gridAugmentation": {
    "orientation": true,
    "translation": true
  }
}
```

Placement and orientation are sampled independently for every row drawn, even if the same action appears twice in a batch. The site choice and color choice in a Go move can therefore see different arrangements.

- `translation` chooses a uniform integer offset along each axis from zero through the grid length minus the board's rounded extent, inclusive. A 9×9 board has 25 placements in a 13×13 grid. A full axis stays fixed.
- `orientation` can reflect any axis and swap axes of equal **grid** length. A nonsquare 2D grid allows four orientations, a square eight and a cube 48. A reflection acts on the entire padded grid, so even with translation disabled it can move the board to the opposite edge.

[Rust](../src/ai/runner/training/augmentation.rs) samples the two choices using independent streams keyed by the run seed and global optimizer step. [PyTorch](grid_transform.py) translates first, then orients the result. Vertex slots, the validity plane and edge subpixels move together. Vertex IDs and training targets stay in game order. Self-play, validation, export and deployed inference use the original placement and orientation.

### Train a 3D example

This example uses 24 vertices on a 3×4×2 board. Scale 2 gives a 5×7×3 grid. The eight edge channels use two subpixels along each axis. The output file can be used with the same Cleg program, `cublatB(3, 4, 2);`, and standard Go rules.

```powershell
New-Item -ItemType Directory -Force -Path checkpoints | Out-Null
$cfg = Get-Content training/go-cnn-run.json -Raw | ConvertFrom-Json
$game = Get-Content training/go.json -Raw | ConvertFrom-Json
$game.board.source = "cublatB(3, 4, 2);"
$cfg.sources = @{ gameConfigGenerator = $game }
$cfg.gameConfigMatcher.board = @{ cleg = @($game.board.source) }
$cfg.grid = @{ sideLens = @(5, 7, 3); embedScale = 2; connPx = 2 }
$path = Join-Path $PWD 'checkpoints/cube.json'
[IO.File]::WriteAllText($path, ($cfg | ConvertTo-Json -Depth 20), [Text.UTF8Encoding]::new($false))
& $runner train --python $python --config $path --run checkpoints/cube
```

To reuse a historical replay window with another architecture, use `--retrain-window RUN ITERATION` with compatible game settings. Replay computes the new model's geometry from saved positions. The checkpoint includes the full grid descriptor.

## Run files and recovery

Each training run lives in its own directory under the repository root. The examples use `$run = ".\checkpoints\go\trial"`. As in [Goes](https://github.com/PratherConid/Goes/blob/c817ad98337f2106453feeec7073a69d37fb6736/ai/src/train.cpp#L902-L923), each iteration produces **one trajectory file**. In Boards each line is a complete `boards-selfplay-v17` game, so the native replay command can read a whole iteration directly.

```text
run.json
trainer/
    state.json
    model.pt
    optimizer.pt
trajectories/
    000001.jsonl
    000002.jsonl
    ...
models/
    000008.pt
    000008.onnx
    ...
metrics.jsonl
```

| File | Purpose |
| --- | --- |
| `run.json` | Resolved sources, learner specification, settings, run ID, seeds and any offline imports. [Resume](#continue-initialize-or-reuse-data) reads this copy. |
| `trainer/state.json` | Commit point. Tracks the iteration, game count, next unused draw ID, sampler, next learning rate, training counters and committed length of the metrics log. `candidate`, `incumbent` and `exported` track the last successful update, promotion and permanent save independently. |
| `trainer/model.pt`, `trainer/optimizer.pt` | Current inference weights and optimizer state after learning starts. When averaging is enabled, the optimizer file also carries the live weights and averaging counter. |
| `trainer/initial.pt` | Only warm starts retain a copy of the starting network. Fresh learners initialize from the model seed. |
| `trajectories/NNNNNN.jsonl` | Self-play games in completion order or the deduplicated games in an offline fit. A game’s `index` identifies its original draw. |
| `models/NNNNNN.pt`, `models/NNNNNN.onnx` | Permanent [scheduled exports](#saving-models) for native self-play and interactive play respectively. These are private to this run until you [publish a model](#publish-an-export). |
| `metrics.jsonl` | One line per iteration with the collection schedule, runtime statistics, replay index, training and validation results and any evaluation scores. |

With evaluation enabled, `matches/` contains the paired game logs referenced by each report’s `matches[].path`. The current promoted opponent uses `trainer/incumbent.onnx` and shares `model.pt` while it is the candidate. An older incumbent keeps its own `trainer/incumbent.pt`.

The [run store](../src/ai/runner/training/store.rs) holds an OS lock on `trainer/.writer.lock`. During collection it appends to `trajectories/NNNNNN.partial` and keeps the schedule and attempt statistics alongside it. It renames the complete trajectory, appends the metrics line and atomically replaces `trainer/state.json`. Only then does it replace the live weights with the staged weights. On restart the writer completes any pending renames and discards uncommitted log bytes. Leave the lock and temporary files in place when copying an interrupted run.

**Keep the trajectories and metrics with the trainer.** The [replay buffer](../src/ai/runner/training/data/window.rs) holds encoded games in RAM. [Resume](../src/ai/runner/training/data/history.rs) selects the saved rows from the iteration files. A growing window can need older games again. To copy a live run, take a consistent snapshot or pause it while copying.

```powershell
# Inspect the latest iteration, verify the committed files and replay the first iteration.
Get-Content "$run\metrics.jsonl" -Tail 1 | ConvertFrom-Json
& $runner archive $run
& $runner replay --input "$run\trajectories\000001.jsonl" --audit "$run\run.json"
```

The [archive command](../src/ai/runner/training/archive.rs) checks file presence, trajectory sizes and committed counts. Replay checks individual game contents and `--audit` also regenerates their setups.

### Saving models

Like [Goes](https://github.com/PratherConid/Goes/blob/c817ad98337f2106453feeec7073a69d37fb6736/ai/src/train.cpp#L705-L735), Boards keeps a model every **8 iterations** by default and at the final `--iterations` target. Set `--saves-every N` or `training.savesEvery` to a positive integer. With `--iterations 18 --saves-every 8`, the retained models are 8, 16 and 18 if training has started by iteration 8. Use `--saves-every 1` to keep every iteration. Before the first optimizer update there is no trained model to export. After that, a save uses the latest trained weights even if the current iteration made no update.

The interval controls permanent exports only. Resume state advances every iteration, and the `latest` teacher picks up every update. Promotion matches still run after each update when enabled. Stopping early leaves the last committed iteration resumable. Extending a run keeps earlier exports and counts from the original iteration numbers. On resume, `--saves-every` overrides the saved setting for that invocation.

## Continue, initialize or reuse data

Resume and retraining require `boards-selfplay-v17` trajectories. Version 16 stored one set of search settings per game and omitted the PUCT mode. Converting those records requires knowing which implementation produced them. Existing weights work directly for matches and for `--warm-start`.

```powershell
# Stop after three total committed iterations, including any already completed.
& $runner train --python $python --run $run --resume --iterations 3

# Change the next learning rate, optimizer batch and self-play collection size.
& $runner train --python $python --run $run --resume --iterations 4 --lr 0.001 --training-batch 32 --games-per-iteration 40

# Initialize compatible weights and start a fresh optimizer and data window.
& $runner train --python $python --config training/go-run.json --run checkpoints/go/warm --warm-start "$run\models\000001.pt"

# Reuse every game from the first iteration.
& $runner train --python $python --config training/go-run.json --run checkpoints/go/offline --retrain "$run\trajectories\000001.jsonl"

# Reuse exactly the training and validation window at the end of iteration 1.
& $runner train --python $python --config training/go-run.json --run checkpoints/go/window --retrain-window $run 1
```

- **Resume** reads `run.json` and restores the latest live and averaged weights, optimizer, learning rate, sampler, counters and replay window. Omit `--config` and `--optimizer`. The original settings file, source tree revision, Python package versions and device can change. The checkpoint omits PyTorch random state. You can switch `--device`, change concurrency, inference, search and exploration settings, adjust the [replay window](#sampling-and-validation), set `--games-per-iteration`, `--training-batch`, `--weight-decay`, `--bias-decay`, `--policy-log-factor`, `--policy-weight` or `--saves-every`, and choose the total `--iterations`. These overrides apply to this invocation and leave `run.json` unchanged. `--lr` sets the next learning rate and subsequent decay continues from it. Game rules, encoder, utility and training targets come from the run.
- **Recovery** starts from the last committed iteration. Unfinished games stay in memory only. After a process exits, fresh draws begin at the saved `nextTask`. An interrupted collection keeps its completion target, teacher and search plans. New self-play settings take effect on the next collection. Recovery checks complete lines from interrupted attempts against the teacher, plan, indexed source and replay. An incomplete final line is truncated before play continues. The trainer draws more games only if needed to reach the target, skipping recovered task IDs. Invalid complete games stop the iteration and leave the offending file and a diagnostic in `trajectories/NNNNNN.rejected.json`. The `collection` report in `metrics.jsonl` lists the completed task IDs for each attempt alongside its aggregate work counters. Recovered games with missing statistics still count toward `verifiedGames` and appear in `gamesMissingTelemetry`.
- **Warm start** imports a PyTorch export with matching game, rule revision, encoder, encoder options, input and output layouts, utility settings, network and grid. The file can stand alone. The new run starts with a fresh optimizer, replay window and validation split.
- **Retrain** accepts raw JSONL files through `--retrain FILE ...` and historical windows through `--retrain-window RUN ITERATION`. Combine them or repeat the window option. A window keeps the original validation assignments and any partial games at its boundary. Adding a raw trajectory also includes earlier decisions from those games. The [importer](../src/ai/runner/training/collection/retrain.rs) takes a union by `(run, split, index)`, counts identical games once and rejects conflicting records or assignments. Games supplied only as raw records receive a fresh split. `collection.imports` in `metrics.jsonl` lists unique and duplicate counts. The learner re-encodes all selected games, skips the self-play threshold and window trimming, then fits once using `samplesPerFresh`. Set `evaluation` to `null` to skip comparisons.

## Configure a run

Start from [go-run.json](go-run.json), [go-cnn-run.json](go-cnn-run.json), [go-mixed-run.json](go-mixed-run.json) or [othello-run.json](othello-run.json). The trainer expands source files relative to these settings and saves the complete declarations and model specification in `run.json`.

| Field | Effect |
| --- | --- |
| `seed` | Unsigned 64-bit seed. Task index, split and stream name determine each random stream independently of scheduling. |
| `modelSeed` | Unsigned 64-bit seed for initializing weights. Defaults to `seed`. Vary it to compare initializations on the same scheduled tasks. |
| `sources` | A [source generator](#game-configuration-generators) chooses where each game starts. Use a literal source, `fixed` or `weightedChoice`. A source contains either `gameConfigGenerator` for a fresh start or `savedGame` for a recorded branch. |
| `gameConfigMatcher` | Required [game-specific predicates](#game-configuration-matchers) for accepting a setup. |
| `encoder` | Registered Rust encoder. Go graph networks and CNNs use `go-graph-v13`, which encodes observations in vertex order. Othello uses `othello-v2`. The encoder supplies `layout.inputs` and `layout.outputs`. All sources must agree on the channels and their order. |
| `encoderOptions` | Go accepts [`nBound`](#go-vertex-bound), [`scoreRadius`](#score-distribution), [`pastOccu`](#go-occupancy-history), [`pastAction`](#go-action-history), [scoring and capture inputs](#go-scoring-and-capture-inputs) and [placement budget inputs](#go-placement-budget-inputs). Othello takes no options. |
| `network` | All architectures default to `width` 128. `residual-graph-v1` requires `layers`. `residual-cnn-v2` defaults to as many layers as the longest grid side. Its `kernelSize` applies only to residual blocks and defaults to 3 (odd and at least 3). See [policy head](#policy-head) for graph and CNN policy width and [global pooling blocks](#global-pooling-blocks) for CNN trunk settings. `pointwise-v1` requires Finish as its only extra action. Othello supplies 16 actor-relative vertex features and the actor’s seat index as global context. For Go, set `scoreChannels` and `scoreComponents` under [score distribution](#score-distribution). Graph and CNN models can keep `ownershipHead: true` when `training.ownership` is zero. This preserves the ownership head for transfer and leaves its weights unchanged during fitting. By default the head exists only for positive ownership loss. |
| `grid` | Required for CNNs only. See [Size a grid](#size-a-grid) for `sideLens`, `embedScale` and `connPx`. |
| `utility` | Optional [game-specific settings](#game-utility) for evaluating outcomes. Go and Quantum Go accept `punishEarlyResign` and `scoreUtilityMultiplier`. Other games accept an empty object. |
| `search` | Set the completion target `games`, full `visits`, optional `cheapProbability`, `cheapVisits`, random `opening` length and `maxEvents` safety limit. Choose [`teacherPolicy`](#choose-the-self-play-teacher) for self-play. See [PUCT settings](#puct-settings), [self-play exploration](#self-play-exploration) and [sampling](#visit-reduction-and-surprise-sampling). |
| `training` | `steps` and `batch` count optimizer steps and sampled action rows per step. Set `savesEvery` for [model retention](#saving-models). Set the [replay window](#sampling-and-validation) with `minRows`, `expandWindowPerRow`, `taperWindowScale` and `taperWindowExponent`. `samplesPerFresh` controls the sample allowance for every iteration. Set [policy scaling and value targets](#how-training-examples-are-formed) with `policyWeight`, `policyLogFactor`, `valueTargets` and `separateValueWeights`. Adjust [auxiliary targets](#auxiliary-targets) with `auxiliaryTargets` and `temporalHorizons`. |
| `evaluation` | Set `pairs`, `visits`, optional `ms` for a second comparison, `opening` and [per-player search settings](#match-players). Each named opponent and the incumbent have a `threshold`. Set the entire section to `null` for training without automatic promotion, including multiplayer Go. |

### Game configuration generators

The Go graph and CNN starters use one fixed source. A `gameConfigGenerator` or `savedGame` can be an inline object or a JSON filename relative to the settings file. The saved run embeds the resolved objects.

```json
{ "sources": { "gameConfigGenerator": "go.json" } }
```

To mix starting points, use the same `weightedChoice` form as a field inside a game generator. This example gives each new game a ⅔ chance of using [go.json](go.json) and a ⅓ chance of using [go-9x9.json](go-9x9.json).

```json
{
  "sources": {
    "kind": "weightedChoice",
    "values": [
      { "gameConfigGenerator": "go.json" },
      { "gameConfigGenerator": "go-9x9.json" }
    ],
    "weights": [2, 1]
  }
}
```

Each game draws independently with replacement. Counts can vary, even across groups of three games. The run seed, split and game index reproduce the choice regardless of worker order. The recorded `origin.source` is the zero-based index in `values`, or 0 for a fixed source. The model matcher must cover every alternative.

All nine games use the same generator forms. A field can be a number, flag, string, array or object, as specified by its game. Use a literal such as `7` or wrap it as `{"kind":"fixed","value":7}`. Fixing an array or object fixes its structure. Its children can still draw their own values.

| Form | Example | Meaning |
| --- | --- | --- |
| Weighted choice | `{"kind":"weightedChoice","values":[false,true],"weights":[1,3]}` | Choose one alternative. Each value needs a positive integer weight. Here `true` has probability ¾. |
| Discrete uniform | `{"kind":"discreteUniform","min":5,"max":10,"step":2}` | Draw 5, 7 or 9 with equal probability. Use ordered bounds and a positive step. The last value is at most `max`. |
| Continuous uniform | `{"kind":"uniform","min":5,"max":8}` | Draw a real value in this interval. Go komi, scoring coefficients and `plyBoundByNumNode` support this form. |

Use `discreteUniform` on numeric fields. Integer fields require integer bounds and steps. For a nullable limit, use `null` for unlimited, or include it among the values of a weighted choice. A numeric range always gives a finite value. Enum names, text and flags accept literals, `fixed` and `weightedChoice`.

A choice at a parent keeps related settings together. Only the selected template's children draw. Separate fields and array indices draw independently, using a stream for each path. Adding randomness to one field leaves unrelated streams unchanged. A match pair shares all settings and reverses the players.

#### Go rules

A Go generator owns `game`, `board` and `rules`. Each `rules` alternative declares its own positive integers `seatCount`, `colorCount` and `turnCount`. Its vectors and matrices must fit those counts. Supply one nonnegative komi per seat, a [scoring declaration](#go-scoring-declarations) and a ko rule of `simple`, `positional` or `situational`. These fields are required even for fixed values.

For example, the following complete generator keeps area scoring, draws White’s komi from ten equally likely half-point values and chooses simple ko with probability ¼ or situational superko with probability ¾. Save it alongside your run settings and reference it by filename, or put the object directly in `gameConfigGenerator`.

```json
{
  "game": "go",
  "board": {
    "kind": "cleg",
    "source": "rectB(randInt(7, 13), randInt(7, 13));",
    "sampling": "per-game"
  },
  "rules": {
    "seatCount": 2,
    "colorCount": 2,
    "turnCount": 2,
    "stones": ["#282929", "#f9f5e8"],
    "turns": [{ "player": 0, "stones": [1] }, { "player": 1, "stones": [2] }],
    "komi": [
      { "kind": "fixed", "value": 0 },
      { "kind": "discreteUniform", "min": 0.5, "max": 9.5, "step": 1 }
    ],
    "koRule": {
      "kind": "weightedChoice",
      "values": ["simple", "situational"],
      "weights": [1, 3]
    },
    "scoring": { "type": "preset", "method": "area", "owners": [[true, false], [false, true]] }
  }
}
```

The starter matchers already cover this example. To narrow eligibility to these rules, replace the following fields **inside the existing `gameConfigMatcher.rules`**. The range matcher also accepts intermediate komi values at play time. Use `oneOf` to restrict it to the ten training values.

```json
{
  "komi": [
    { "kind": "oneOf", "values": [0] },
    { "kind": "range", "min": 0.5, "max": 9.5 }
  ],
  "koRule": { "kind": "oneOf", "values": ["simple", "situational"] },
  "scoring": { "type": "preset", "method": "area", "owners": [[true, false], [false, true]] },
  "allowSuicide": false
}
```

- **Boards.** Set `board.source` to a Cleg program or a `weightedChoice` of programs. The choice is independent of the rules. The selected program runs with a fresh seed per game or the seed specified by `sampling: "fixed"`. The [9×9 generator](go-9x9.json) fixes the board and uses area scoring. It shares the komi, ko, suicide and ply-limit distributions of [go.json](go.json).
- **Rules.** You can choose a complete `rules` template or vary `stones`, `turns`, `scoring`, `komi`, `playerLimits`, `globalLimits`, `koRule`, `forcedPassOnly`, `allowSuicide`, `moveBounds` and `setup`. Lists allow choices of the whole list and its elements. Each turn also allows choices of `player`, `stones`, `friendly` and `protected`.
- **Indexing.** Seat IDs start at 0. Stone IDs start at 1. Rows of `playerLimits` follow the stone array and columns follow seat order. A nonempty `setup` needs one entry per vertex of the generated board. Use 0 for an empty vertex.
- **Validation.** Every possible value must satisfy the [model matcher](#game-configuration-matchers), including every combination of independent choices inside a single matched turn. The trainer checks this before play. The generator stays in `run.json`, the model carries the matcher, and each trajectory records its concrete rules. Ordinary replay uses those rules directly. `replay --audit` also repeats the draws.

### Go scoring declarations

Both `rules.scoring` in the generator and `gameConfigMatcher.rules.scoring` accept a **preset** or **custom** declaration. Use `kind: "weightedChoice"` around whole declarations to draw one per game. Use `kind: "oneOf"` at the same level in the matcher to allow a list of complete declarations. Either list may mix both types.

**Preset.** The [standard generator](go.json) draws one method for the whole board. The [CNN matcher](go-cnn-run.json) uses the same method names in a `oneOf` predicate without weights.

```json
{
  "type": "preset",
  "owners": [[true, false], [false, true]],
  "method": {
    "kind": "weightedChoice",
    "values": ["area", "territory", "stone", "territoryonly", "captureonly"],
    "weights": [1, 1, 1, 1, 1]
  }
}
```

`owners[color][seat]` is a boolean, with the same row and column order as `playerLimits`. Each of the `colorCount` rows has exactly `seatCount` flags. In a two-seat game, `[true, true]` gives both seats credit for that color and `[false, false]` leaves it unowned. The turn schedule independently controls who can place a color.

Use `weightedChoice` to draw a whole matrix, one row or a single flag. A matcher can use `oneOf` or `any` at each of those levels. For example, `[true, {"kind":"any"}]` requires the first seat to own the color and leaves the second seat's ownership unrestricted.

The matcher compiles each color independently. A row with `k` unrestricted flags produces `2^k` possible coefficient tables for that color. The existing limit of one million capture coefficients applies to the expanded matrix for each method. Use `"scoring": {"kind":"any"}` if the model accepts arbitrary coefficients.

The [five methods](#go-scoring-and-capture-inputs) use the same calculation as **Generate scoring** in the game editor. For `territory` and `captureonly`, capturing a color the actor does not own earns that actor one point. Otherwise every other seat shares the point equally. A solo player gets no points for capturing an owned color.

**Custom.** Supply a table for each color under `colors`. Here a stone of the first color earns half a point for seat 0. You can vary the complete list, any color's table, a points vector, the capture matrix, one of its rows or a single coefficient.

```json
{
  "type": "custom",
  "colors": [
    { "territory": [1, 0], "stones": [0.5, 0], "captures": [[0, 0], [0, 0]] },
    { "territory": [0, 1], "stones": [0, 1], "captures": [[0, 0], [0, 0]] }
  ]
}
```

For example, set `rules.scoring.colors[0].captures[1]` to the following object to vary the credit for seat 1 capturing a stone of color 1. The first row awards no points. The second draws a penalty for seat 0 and awards one point to seat 1.

```json
{
  "kind": "weightedChoice",
  "weights": [3, 1],
  "values": [[0, 0], [{ "kind": "uniform", "min": -1, "max": 0 }, 1]]
}
```

The corresponding `gameConfigMatcher.rules.scoring.colors[0].captures[1]` can accept exactly those rows with `{"kind":"oneOf","values":[[0,0],[{"kind":"range","min":-1,"max":0},1]]}`. A row like `[-0.5,0]` fails this predicate. Use [scoring inputs](#go-scoring-and-capture-inputs) to expose selected coefficients to the network.

### Go placement limits

For a placement-limit example, add this field to `rules` to choose a matrix, then a row, then a cell. Half the games have no limits. In the second matrix, stone 2 has a limit of 4 for seat 1. The first row then gives seat 0 either an unlimited supply of stone 1 or a limit drawn from 1, 3 and 5.

```json
{
  "playerLimits": {
    "kind": "weightedChoice",
    "weights": [1, 1],
    "values": [
      [[null, null], [null, null]],
      [
        {
          "kind": "weightedChoice",
          "weights": [1, 1],
          "values": [
            [null, null],
            [{ "kind": "discreteUniform", "min": 1, "max": 5, "step": 2 }, null]
          ]
        },
        [null, 4]
      ]
    ]
  }
}
```

For this example set `gameConfigMatcher.rules.playerLimits[0][0]` to `{"kind":"oneOf","values":[null,1,3,5]}` and `[1][1]` to `{"kind":"oneOf","values":[null,4]}`. The [optional budget inputs](#go-placement-budget-inputs) use the actual limits for each draw. Changing a field’s distribution leaves the channel layout unchanged.

Every Go graph network and CNN receives [global rule channels](../Architecture.md#go-observations-and-history), even for fixed rules. After the turn and pass channels, the encoder supplies each seat’s komi divided by 20, then the three `koRule` bits in the order `simple`, `positional`, `situational`, then `allowSuicide`. For example, komi `[0, 7.5]`, situational superko and no suicide give `[0, 0.375, 0, 0, 1, 0]`.

#### Go move bounds

Set `moveBounds` inside the generator’s `rules`. Both fields are optional. The graph and ordinary CNN starters share [go.json](go.json). The [mixed starter](#mixed-go-rulesets) sets the multiplier separately for each ruleset. All three use only the multiplier. This example also sets an absolute cap.

```json
{
  "moveBounds": {
    "maxPlies": 250,
    "plyBoundByNumNode": { "kind": "uniform", "min": 2.5, "max": 3.5 }
  }
}
```

- `maxPlies` is an absolute ply limit. Omit it or set it to `null` for no absolute cap.
- `plyBoundByNumNode` is a nonnegative multiplier. After constructing the board, Go draws it once and takes `floor(multiplier × vertex count)`. On 9×9 this gives 202–283 plies. The smaller cap wins, so the example allows 202–250. A match pair shares the draw.
- The limit counts completed plies, including passes and opening moves. At the limit Go scores the current position using the game’s scoring weights and komi. Training gets the normal outcome and ownership targets. The separate `search.maxEvents` safety check (`--max-events` in standalone play) reports an error if there is still no result.

`--ply-bound-by-num-node MIN MAX` overrides the multiplier in every fresh Go source and keeps its absolute cap. Use it with a new training run or with `describe`, `selfplay` or `match` and `--config`. A new run saves the override in `run.json`. Resume uses those settings. For `replay --audit`, use the saved run or repeat the override alongside the original source.

#### Othello dimensions

The [Othello starter](othello-run.json) draws `dimensions.width` and `dimensions.height` independently. Width is 6 with probability ⅓ and 8 with probability ⅔. Heights 6, 8 and 10 are equally likely. All six combinations can occur. Both games of a match pair use the same dimensions.

Each dimension must be an integer of at least 2. To generate only 6×6 and 8×8, choose the whole `dimensions` object. A chosen object can also contain a distribution for either axis. The matcher still checks each axis separately.

```json
{
  "game": "othello",
  "dimensions": {
    "kind": "weightedChoice",
    "weights": [1, 2],
    "values": [{ "width": 6, "height": 6 }, { "width": 8, "height": 8 }]
  }
}
```

#### Standalone self-play

The other seven games support `selfplay` and `match` with their registered built-ins. Use ordinary setup field names. For a [Cleg start](#run-the-native-tools-directly), place a `rules` object alongside `game` and `board`. You can choose a complete `rules` template or generate individual fields inside it. For a flat setup put `kind`, `values` and `weights` alongside `game`, with one settings object per value. Keep the game ID and board source outside the alternatives. Omitted fields retain the game's defaults.

| Game | Fields that accept generators |
| --- | --- |
| Hex | `size`, `swap` |
| Gomoku | `size`, `variant`, `winLength` |
| Checkers | `variant`, `dimensions` and each axis, `side` (1 or −1), `setup` and its cells |
| Quantum Go | `players`, `groupSizes` and its entries, `resolution`, `resolutionOrder`, `failedPlacement`, `resolveSameColor`, `touchAutocollapse` |
| Dots and Boxes | Cleg `selector`, or `faces` and their vertex lists on an explicit graph |
| Chess | `variant`, `dimensions` and each axis, `size`, `fen`, `position`, `number`, `seed`, Cleg `randomized`, `opening`, `palaceCenters`, `baseDefinitions`, `customPieces` and their fields, `drawLimits` and each limit, `checkAttackOnKing` |
| Amazons | `variant`, `dimensions` and each axis, `size`, `position`, `seed`, Cleg `randomized`, `programs` and its `base_definitions` and `queen` entries |

For example, use this file with `boards-ai selfplay --config gomoku.json --games 2 --visits 8 --output games.jsonl`. Choose either a small board with four in a row or a larger board with five. Only the larger board chooses a variant.

```json
{
  "game": "gomoku",
  "kind": "weightedChoice",
  "weights": [1, 1],
  "values": [
    { "size": 7, "winLength": 4 },
    {
      "size": 11,
      "winLength": 5,
      "variant": { "kind": "weightedChoice", "values": ["freestyle", "exact"], "weights": [1, 1] }
    }
  ]
}
```

The ordinary game constructor checks the resolved start, including board-dependent details such as the legal squares in a Checkers setup or the fit of a Chess opening. Invalid draws stop the task and report the seed. The runner never retries until a draw happens to fit.

### Game configuration matchers

Every training JSON must declare `gameConfigMatcher`. The [Go](go-run.json) and [Othello](othello-run.json) starters are complete examples. All fields must match together. Each declared source must pass before training begins. Adding a program or value to the matcher alone schedules no games. Retraining also checks each imported game against the new learner.

| Predicate | Example | Meaning |
| --- | --- | --- |
| Literal | `7.5`, `false`, `null` | That exact value. An object or array fixes the structure and can contain predicates. |
| Any | `{"kind":"any"}` | Every valid value for this field, including `null` where the game permits it |
| One of | `{"kind":"oneOf","values":[7.5]}` | Accept a value if it satisfies any listed alternative. Use a nonempty list. |
| Range | `{"kind":"range","min":5.5,"max":8.5}` | Numeric fields only, inclusive, with at least one endpoint. Excludes `null`. |

**Othello** accepts a complete `dimensions` predicate. This example accepts only two square boards.

```json
{
  "gameConfigMatcher": {
    "dimensions": {
      "kind": "oneOf",
      "values": [{ "width": 6, "height": 6 }, { "width": 8, "height": 8 }]
    }
  }
}
```

Use `"dimensions": {"width":{"kind":"oneOf","values":[6,8]},"height":{"kind":"range","max":10}}` to test the two axes independently. The [starter](othello-run.json) accepts every valid rectangle with `"dimensions":{"kind":"any"}`.

**Go** requires `board` and `rules`. See [go-run.json](go-run.json) for the complete structure.

Use `board.cleg` for a literal list of board programs and `board.clegList` for one Cleg program that returns a `string[]` of board programs. Either field can stand alone. The [CNN starter](go-cnn-run.json) uses both. Its literal entry matches the random rectangle program in [go.json](go.json), and `rectangles(7, 13);` adds all 49 fixed rectangles with each side from 7 through 13.

Write a short `clegList` as a string. For a longer program, use `{ "lines": [...] }` with one string per line. Boards joins the lines with newlines.

When compiling the matcher, `describe` and new runs evaluate `clegList` once without a seed or fonts. The [parser](../src/core/cleg/syntax/) checks the returned programs without executing them, so those programs can contain `randInt`. Boards appends them to the literal entries and removes duplicates after normalization. At least one program must remain. Saved runs and models store the resolved `board.cleg` list.

- `rules` is one object or a `oneOf` list of complete rule objects. Each object declares its own `seatCount`, `colorCount` and `turnCount`. All other rule fields are required predicates. An array accepts `any`, a list of predicates in index order, or `oneOf` complete lists. Each alternative must respect the declared counts.
- `turns` follows the turn cycle. Each turn has a `player`, offered `stones`, and optional `friendly` and `protected` sets that default to empty. A literal set ignores order and duplicates. Predicates within a set match distinct color IDs in ascending order. Seat IDs start at 0 and color IDs at 1.
- `stones` matches the display palette. `setup` matches initial occupancy in vertex order. Use `[]` for an empty board of any size.
- [Scoring declarations](#go-scoring-declarations) compile to predicates on the actual coefficients in color order. A hand-edited table matching a preset's coefficients qualifies too. A method applies across all colors. A model accepting area and stone-only scoring rejects a mix of the two unless a complete alternative admits it. Use `{"kind":"any"}` for `scoring` to accept arbitrary weights.
- `komi` follows seat order. Komi, `koRule` and `allowSuicide` have dedicated global inputs. The matcher also checks `forcedPassOnly`.
- `playerLimits[color][seat]`, `globalLimits[color]` and `maxPlies` accept `null` for unlimited, `{"kind":"range","min":0}` for every finite limit, or `{"kind":"any"}` for both. Array indices start at 0.
- `maxPlies` matches the resolved integer or `null` stored in the game. For a size-dependent limit, generator validation uses the exact size of a fixed board. For per-game Cleg, validation considers sizes from 1 through `nBound` without sampling the program. It checks `setup` and `maxPlies` together at each size. A nonempty setup fixes the required number of vertices. All Go starters use `any` for `maxPlies` so the exported model also plays unlimited games.
- When any accepted turn can offer several colors, the encoder saves `includeSelection: true` so that all sources use the same pending-site channel.

### Mixed Go rulesets

[go-mixed-run.json](go-mixed-run.json) chooses plain rectangles and [Nice Drop](../public/board_presets/rect_13_13_nice_drop_0.05.cleg) equally. Both draw width and height independently from 9 through 15 and fit a 15×15 CNN grid. Nice Drop draws a uniform fraction `p` from 0 to 0.1 per game, removes `floor(p × width × height)` randomly chosen vertices, then keeps only the edges and vertices of surviving unit squares. This second step can remove additional vertices.

The matcher accepts both random programs and all 49 fixed sizes for each board type. Fixed-size Nice Drop programs use the preset’s 0.05 fraction.

Self-play chooses each of the nine [Go variants](../src/games/go/presets.ts) below with probability 1/9, independently of board size. Each game draws both seats’ komi, the ko rule, suicide permission and one of the [five scoring tables](#go-scoring-and-capture-inputs). Self-play starts on an empty board. The model also accepts games with initial stones.

| Ruleset | Seat cycle | Colors offered on successive turns | [Ply bound](#go-move-bounds) for N vertices |
| --- | --- | --- | --- |
| Ordinary Go | 12 | 1, 2 | `floor(Uniform(2.5, 3.5) × N)` |
| Friend Go | 12 | 1 or friendly 3, 2 or friendly 3 | `floor(Uniform(2.5, 3.5) × N)` |
| Coin Go | 12 | 1 or 3, 2 or 3 | `floor(Uniform(2.5, 3.5) × N)` |
| Sabotago | 12 | 1 or limited 2, 2 or limited 1 | `floor(Uniform(2.5, 3.5) × N)` |
| Two-ply Go | 1221 | 1, 2, 2, 1 | `floor(Uniform(2.5, 3.5) × N)` |
| Alt Two-ply Go | 1122 | 1, 1, 2, 2 | `floor(Uniform(2.5, 3.5) × N)` |
| Four-color Go | 1212 | 1, 2, 3, 4 | `floor(Uniform(4, 6) × N)` |
| Four-color Two-ply Go | 1221 | 1, 2, 3, 4 | `floor(Uniform(4, 6) × N)` |
| Four-color Alt Two-ply Go | 1122 | 1, 2, 3, 4 | `floor(Uniform(4, 6) × N)` |

Friend Go and Coin Go share a generator branch. Two-ply Go and Alt Two-ply Go share another. Each shared branch has weight 2 and draws its two schedules equally. Each four-color schedule has its own branch because the seat order also determines ownership of colors 1 through 4.

Friend Go and Coin Go protect color 3 and leave it unowned. For these games and Sabotago, both seats start with the same allowance, drawn uniformly from 0 through 5. Each seat spends its allowance independently on color 3 or, in Sabotago, the opponent’s color.

The full schedule targets 500 games per iteration. For a small local check, use the [first run](#first-run) environment with these overrides.

```powershell
& $runner describe --config training/go-mixed-run.json
& $runner train --python $python --config training/go-mixed-run.json --run checkpoints/go/mixed-trial --workers 1 --min-rows 8 --games-per-iteration 4 --full-visits 4 --cheap-visits 1
```

Use separate `weightedChoice` fields at `board.source` and `rules` to mix boards and rules independently. Use a choice at `sources` when the two must change together. To vary just the schedule at fixed counts, choose complete `turns` lists. In `gameConfigMatcher.rules`, use `oneOf` with one complete predicate per supported ruleset. Even `{"kind":"any"}` for `turns` respects its branch’s counts.

The model takes the largest seat, color and turn counts in the matcher independently. Call these sizes P, C and T. A model accepting (2 seats, 4 colors, 4 turns) and (3 seats, 3 colors, 3 turns) has capacity (3, 4, 4). A game with those three maxima still needs its own matching branch. Boards saves the derived `encoderOptions.capacity` when the counts vary. Leave it out of the run settings.

Global rule inputs are optional. A `true` leaf adds one binary channel. A `false` leaf, an omitted key or a `null` array or turn adds none. Each supplied array has the full model length. The bit is zero when the selected seat, color or turn is absent.

| `encoderOptions` key | Shape | What makes the bit 1 |
| --- | --- | --- |
| `seatExists` | P flags | The seat exists. |
| `colorExists` | C flags | The color exists. |
| `turns[t].exists` | One flag | Turn t exists in the cycle. |
| `turns[t].player` | P flags | The specified seat plays turn t. |
| `turns[t].stones`, `.protected`, `.friendly` | C flags each | The corresponding set contains that color. |
| `forcedPassOnly` | One flag | Voluntary passes are forbidden. |

The `turns` array has T entries. Array indices start at zero, so the first color flag represents color ID 1. These bits describe the entire schedule and remain fixed during a game. The current-turn input advances through the actual cycle.

The mixed starter reserves two seats, four colors and four turns. Four flags and four [placement budgets](#go-placement-budget-inputs) distinguish the variants even on an empty board.

```json
{
  "colorExists": [false, false, true, false],
  "turns": [
    { "friendly": [false, false, true, false] },
    { "player": [true, false] },
    null,
    { "player": [true, false] }
  ],
  "playerStoneBudget": [[null, 4], [4, null], [4, 4], [null, null]]
}
```

Two flags indicate whether color 3 exists and whether it is friendly on the first turn. Two more indicate whether seat 1 takes the second and fourth turns, respectively. These two bits give `00` for alternating play, `01` for Two-ply Go and `10` for Alt Two-ply Go. The budgets track each seat’s remaining placements of the opponent’s color and color 3. Missing entries in smaller games contribute zeros. Output masking always uses the actual game.

### Go scoring and capture inputs

The [graph](go-run.json) and [ordinary CNN](go-cnn-run.json) starters use 18 global channels. Eleven describe the turn, passes and basic rules. Three distinguish the five scoring tables drawn by [go.json](go.json). Four record captures.

The [mixed CNN](go-mixed-run.json) uses 50 global channels. Nineteen describe the turn, passes, basic rules and the four flags above. Three scoring coefficients distinguish the five tables. Eight counters cover four captured colors and two capturing seats. The four placement budgets use five channels each.

| Scoring rule | Territory | Stones | Captures |
| --- | ---: | ---: | ---: |
| Area | 1 | 1 | 0 |
| Territory | 1 | 0 | 1 |
| Stone only | 0 | 1 | 0 |
| Territory only | 1 | 0 | 0 |
| Capture only | 0 | 0 | 1 |

Each ruleset’s matcher accepts exactly these five complete tables. All colors use the same scoring rule, so the encoder reads one coefficient per column from the first color. When captures score, removing an owned stone gives its owner’s opponent one point, including for self-capture. Removing an unowned stone credits the capturing seat.

Go graph networks and CNNs support two independent masks in `encoderOptions`. A missing or `null` branch adds no inputs. For each boolean leaf, `true` reserves one global channel even when the value is zero, and `false` skips it. The layout stays fixed across games and positions.

```json
{
  "encoderOptions": {
    "nBound": 169,
    "scoring": [
      {
        "territory": [true, false],
        "stones": [true, false],
        "captures": [null, [false, true]]
      },
      null
    ],
    "captureCounts": [[true, true], [true, true]]
  }
}
```

Use the [model maxima](#mixed-go-rulesets) for C colors and P seats. Each supplied outer array has C entries in palette order. Each color in `scoring` takes `null` or an object with any of the keys `territory`, `stones` and `captures`. For example, `{"stones": [true, false]}` selects only the first seat’s stone coefficient for that color. Each inner array has P entries, including the list of rows in `captures`. Colors in channel names start at 1. Seat IDs and JSON indices start at 0.

- `scoring` mirrors the resolved coefficient tables for either declaration type. For each color, the encoder reads `territory[recipient]`, `stones[recipient]` and `captures[capturingSeat][recipient]` in that order. Each selected channel carries the signed coefficient directly. The example adds `scoring.1.territory.0`, `scoring.1.stones.0` and `scoring.1.captures.1.1`.
- `captureCounts` selects cumulative counts by captured color and capturing seat. The example adds `captureCounts.1.0`, `captureCounts.1.1`, `captureCounts.2.0` and `captureCounts.2.1`. Each channel holds the count on the current branch divided by [`nBound`](#go-vertex-bound). Repeated captures can bring it above 1.

The [matcher](#game-configuration-matchers) controls which games can use a model. When training across scoring tables, select the coefficients the model needs to distinguish them. Changing the selected channels changes the model’s input layout. You can [retrain from existing trajectories](#continue-initialize-or-reuse-data) to regenerate the inputs.

### Go placement budget inputs

Set `encoderOptions.playerStoneBudget` and `encoderOptions.globalStoneBudget` independently of matching. Omit either array to omit that entire group of inputs. Within an array, `null` omits a block. A width from 0 through 53 adds one bit for a finite limit and that many [remaining-count channels](../Architecture.md#go-observations-and-history). Width 0 retains just the bit. Unlimited play gives all zeros. A finite limit with zero remaining gives all ones.

For example, this two-color, two-seat encoder tracks the first seat’s allowance for the first color, and whether there is a global limit for the second color. It uses five extra global channels.

```json
{
  "encoderOptions": {
    "nBound": 169,
    "playerStoneBudget": [[3, null], [null, null]],
    "globalStoneBudget": [null, 0]
  }
}
```

### Game utility

**Go and Quantum Go** use both rank and score when there are at least two seats. At the end of the game, compare each seat to its k opponents. A win contributes +1, a tie 0 and a loss −1. Average these comparisons to get the rank R. For each scored comparison on an N-vertex board, compute `(2/π) atan((your score − opponent score) / (2√N))`. Average those contributions to get S. The [game utility](../src/games/go/utility.rs) is

```text
U = (k × R + m × S) / (k + m)
```

Set `utility.scoreUtilityMultiplier` or pass `--score-utility-multiplier` to `train`, `selfplay` or `match`. The default `m = 1` weights S by 1/k relative to R, then normalizes to [−1, 1]. For example, winning by six points on nine vertices gives R = 1 and S = 0.5. With two seats the winner gets +0.75 and the loser −0.75. Set `m = 0` for pure rank. Larger finite, nonnegative settings give score more influence. Game winners still come from the rules. Solo Go and the other games retain their win/draw/loss utility.

**MCTS must estimate expected terminal utility for the current search.** For each pair, Go uses the predicted probabilities of finishing ahead and behind for the rank contribution. It computes the score contribution as `Σ p(d) f(d)` over that pair’s [predicted margin distribution](#score-distribution). At the default zero center, `f(d) = (2/π) atan(d / (2√N))`. N counts real vertices on the current board.

For example, with two seats, nine vertices and `m = 1`, a guaranteed six-point win gives +0.75. Equally likely wins by three or nine points give the same win probability and mean margin, but the expected utility is only `(0.6476 + 0.8128) / 2 ≈ 0.7302`. Applying the arctangent to the mean margin would hide that difference. [Built-in heuristics](../Architecture.md#game-utility) use the arctangent as part of a deterministic assessment of the current board.

Comparisons involving a resignation or timeout contribute zero to S. An active player always ranks above a player who resigned or timed out. By default resigned players tie with one another. Set `"utility": { "punishEarlyResign": true }` at the top level of a training JSON or pass `--punish-early-resign` to `train`, `selfplay` or `match` to rank earlier resignations lower. Use `--punish-early-resign=false` to override a true JSON setting. This affects games with multiple resignations, including saved branches. Self-play does not automatically resign. Paired matches currently have only two seats.

The runner stores the resolved objective in `run.json`, each game record and the model specification. Self-play with a neural model uses its saved settings. A conflicting flag is an error. In a match, each model keeps its own settings. Match flags control built-in opponents and the reported terminal utilities. A different model objective appears in that teacher’s `modelUtility` field. Replay uses the recorded settings. Resume, warm starts and retraining require the same objective. The [game configuration matcher](#game-configuration-matchers) independently specifies which games the network can play.

### Score center

Go and Quantum Go can use a separate score curve for each pair of seats during search. All three Go starters enable this option. Set `search.utility.dynamicScoreFraction` to 0 or pass `--dynamic-score-fraction 0` to turn it off. The following settings reproduce the starters.

```json
"search": {
  "utility": {
    "dynamicScoreFraction": 0.75,
    "dynamicCenterZeroWeight": 0.2,
    "dynamicCenterScale": 0.75
  }
}
```

| Field in `search.utility` | Flag for `train`, `selfplay` and `match` | Meaning |
| --- | --- | --- |
| `dynamicScoreFraction` | `--dynamic-score-fraction` | Fraction α of the score weight assigned to the centered term, from 0 to 1. Defaults to 0. |
| `dynamicCenterZeroWeight` | `--dynamic-center-zero-weight` | Fraction z of the expected lead to pull toward zero, from 0 to 1. Defaults to 0.2. |
| `dynamicCenterScale` | `--dynamic-center-scale` | Positive scale s. Defaults to 0.75. |

At the root, let μ be the mean of the signed pairwise margin distribution. A built-in heuristic uses its deterministic score difference. Set `w = s√N` and `c = clamp((1 − z)μ, μ − w, μ + w)`. For example, a root lead of 10 points on 9×9 gives a center of 8 with the starter settings. For every visit in that search, use

```text
f(d) = (2/π) [(1 − α) atan(d / (2√N)) + α atan((d − c) / w)]
```

Average this curve over each leaf’s margin bins. At scored endings apply it to the exact margin, including points outside the bins. A new decision computes new centers. The uniform opening teacher has no lead estimate and uses the ordinary zero-centered objective. The model’s total score weight, reported points, winners and terminal training labels stay independent of the search root.

Each [match player](#match-players) can set its own score center under `utility` in its search options. The top-level `utility` controls the game objective shared with the model.

### Choose the self-play teacher

The teacher is the evaluator used inside MCTS. A fresh run starts with **uniform MCTS** entirely in Rust. At each decision the evaluator assigns equal priors to legal next actions and assigns equal probabilities to the three results for each pair of seats. The game applies known resignations before search backs up the estimate. Search still uses terminal results, exploration noise and visit counts. For example, a Go site choice and a subsequent color choice each get their own uniform prior. The learner starts with weights initialized from `modelSeed`. A `--warm-start` run uses the supplied weights for both the initial teacher and the learner.

**`search.games` is a completion target.** Like [Goes](https://github.com/PratherConid/Goes/blob/c817ad98337f2106453feeec7073a69d37fb6736/ai/src/training/self_play.cpp#L216-L257), training starts a replacement whenever a game finishes until the target is reached. Players finish any move in progress, including fresh searches for the remaining choices. Any additional games finishing at that boundary also count. The other games pause between moves and continue on the same workers after training. This keeps inference batches supplied even when game lengths vary. Standalone `selfplay` and `match` still run exactly the requested tasks.

For a long run, use one command with `--iterations N`. Starting a new process for each iteration discards unfinished games every time. With many workers this can favor short games and lose a large share of the searches. Check `inProgress` in the [self-play summary](#monitor-training).

A continuing game keeps its board, history, random streams, visit plan and earlier search results. Its next move uses the next collection’s teacher. A finished record names the teacher that finished the game. The replay window counts the game’s entire contribution as uniform when that teacher was uniform.

After splitting off validation games, the trainer checks whether the cumulative training row count has reached `training.minRows` (default 2,048). Unselected searches and forced actions add no rows. Each sampled copy of a searched action contributes one row, including copies of cheap searches. The trainer commits every collection, even below the threshold. If the run ends before the first update, resume with a larger total `--iterations`.

```powershell
& $runner train --python $python --config training/go-run.json --run checkpoints/go/trial32 --min-rows 2048 --games-per-iteration 32 --iterations 2
```

This command requests two collections of at least 32 games. If they produce 1,200 and 1,100 training rows respectively, both use uniform MCTS. The first collection falls below the threshold and earns no samples. The second reaches the threshold, so training draws `4 × 1,100 = 4,400` samples from the newest 2,048 rows. The default teacher switches to that candidate for the next collection.

`collection.schedule` in `metrics.jsonl` records the teacher and its iteration. A working model path can refer to different weights after the next update. Replay uses the recorded game and needs no weights. `teacherIteration` is zero for the initial teacher. `teacherAge` counts completed iterations since the current teacher was produced in this run. Offline fits skip self-play.

`search.teacherPolicy` controls which evaluator plays subsequent games.

| Policy | Teacher after a collection |
| --- | --- |
| `latest` (default) | Use the latest committed candidate regardless of evaluation results. |
| `fixed` | Keep the initial teacher throughout training, either uniform or the warm-start network. |
| `promoted` | Keep the initial teacher until a candidate passes evaluation, then use the latest promoted network. Requires evaluation. |

The optimizer always resumes from the most recently committed training state. Changing the teacher policy requires a new run. A reference opponent is loaded from its configured path. Use a separate filename for each opponent you want to keep fixed. Each game records the resolved player, seat map and search parameters. Built-in heuristics can be evaluation opponents. The trainer rejects `search.teacher`.

### PUCT settings

Boards follows [Goes’ numeric defaults](https://github.com/PratherConid/Goes/blob/bb70368fe6423b73fb8395bb3a0f08aed4fd2152/ai/src/mcts/mcts.cpp#L9-L29). Use `search.puct` in a training configuration. The flags below apply to `train` (self-play only) and `selfplay`. The [match command](#match-players) accepts these fields separately for each player. The browser exposes them under **MCTS → PUCT settings**.

| Flag | Field inside `puct` | Play and matches | Self-play |
|---|---|---:|---:|
| `--puct-mode` | `mode` | `sequential` | `sequential` |
| `--c-puct` | `coefficient` | 1 | 1.1 |
| `--puct-log-growth-coeff` | `logGrowthCoeff` | 0.45 | 0 |
| `--puct-log-growth-base` | `logGrowthBase` | 500 | 500 |
| `--root-fpu-reduction` | `rootFpuReduction` | 0.1 | 0 for full searches |
| `--fpu-reduction` | `fpuReduction` | 0.2 | 0.2 |
| `--fpu-parent-weight-pow` | `fpuParentWeightPow` | 2 | 2 |

At N child visits the exploration coefficient is `coefficient + logGrowthCoeff × ln(1 + N/logGrowthBase)`. The base must be positive. A zero growth coefficient keeps exploration constant. First-play urgency (FPU) estimates the value of an unvisited action. Cheap searches with zero base weight use `fpuReduction` at the root as well as below it. The exponent controls how quickly the search mean replaces the original evaluation as more prior mass is explored. All numeric parameters must be finite and nonnegative.

[Sequential PUCT](../src/ai/search/selection.rs) compares immediate actions at each decision. Flat PUCT compares consecutive choices by one player together. For example, a site with prior 0.6 followed by color probabilities 0.45 and 0.55 becomes two choices with priors 0.27 and 0.33 once the site is evaluated. Each competes with its own visit count and value. A forced visit to the site restricts the comparison to paths starting there. The site still receives one visit for either color, and its policy target is over sites and any other legal first actions. In both modes, playing the site starts a fresh search for the color with its own budget and training target.

The [mixed Go starter](go-mixed-run.json) sets `"puct": { "mode": "flat" }` inside `search` for self-play. The other starters use the sequential default. A simulation opens at most one new decision. When many sites have similar priors, an unopened site can outrank every individual color continuation. A small budget can therefore go entirely toward opening sites. The later color search still receives its own budget.

Flat PUCT follows the next decision even across completed moves. This includes two-ply Go and Othello positions where an automatic pass gives the same player another choice. An opponent's decision, a chance event or the end of the game stops the path.

For example, add `"puct": { "logGrowthCoeff": 0.2, "logGrowthBase": 250 }` inside `search` to enable logarithmic growth in self-play while keeping the initial coefficient at 1.1. The equivalent flags are `--puct-log-growth-coeff 0.2 --puct-log-growth-base 250`.

### Match players

Use `--model-search` for `--model` and `--against-search` for `--against`. Each takes a JSON object with optional `puct` and `utility` fields. Omitted fields use the play defaults independently for each player. A model file supplies its game objective. Its PUCT mode and [score center](#score-center) come from the player settings. For example, to compare the search modes at equal score centering on a Go source that allows color choices, use these Bash arguments with `boards-ai match`.

```bash
--model new.pt --model-search '{"puct":{"mode":"flat"},"utility":{"dynamicScoreFraction":0.75}}' \
--against old.pt --against-search '{"puct":{"mode":"sequential"},"utility":{"dynamicScoreFraction":0.75}}'
```

The opening and budget are shared. A player keeps its settings when the seats swap. Match records list the players in command order. For seat `s`, look up `teachers[seatPlayers[s]].search`. Self-play uses `teachers[0].search` for all seats. Omit search settings entirely for move samplers and external engines.

For optional promotion matches, configure the candidate, each named opponent and the incumbent independently. This example uses the play defaults for the incumbent.

```json
{
  "evaluation": {
    "pairs": 8,
    "visits": 64,
    "candidate": { "puct": { "mode": "flat" } },
    "opponents": {
      "score-atari": { "threshold": 0.55, "search": { "puct": { "mode": "sequential" } } }
    },
    "incumbent": { "threshold": 0.5 }
  }
}
```

### Self-play exploration

The [runner](../src/ai/runner/decision.rs) starts every self-play search with zero visits. It evaluates every neural request, including repeated observations. By default a cheap search uses the original priors and ordinary first-play urgency. A full search, including one with reduced visits, uses the configured root FPU reduction, applies the early-to-late policy temperature, mixes in one [Dirichlet draw](../src/ai/selfplay/noise.rs) over legal actions and can force additional visits. Interactive play and paired matches start a new tree at each non-forced action. Only repeated analysis of the same root and settings can accumulate visits.

The trainer and native `selfplay` accept the same flags below. The last column gives [shared defaults](../src/ai/selfplay/defaults.json). An omitted field in `search.exploration` takes its default.

| CLI flag | Field under `search.exploration` | Meaning and default |
| --- | --- | --- |
| `--root-noise-weight` | `rootNoiseWeight` | Fraction of the full root prior replaced by noise, 0.25. Set to 0 to disable noise. |
| `--root-noise-concentration` | `rootNoiseConcentration` | Positive total concentration over all legal actions, 10.83. |
| `--forced-playouts` | `forcedPlayouts` | Nonnegative coefficient for revisiting explored actions, 2. Set to 0 to disable forcing. |
| `--root-temperature-early`, `--root-temperature` | `rootTemperatureEarly`, `rootTemperature` | Positive temperatures for full-search priors before noise, 1.25 and 1.1. |
| `--move-temperature-early`, `--move-temperature` | `moveTemperatureEarly`, `moveTemperature` | Nonnegative temperatures for choosing one action on both budgets, 0.75 and 0.15. Zero chooses a maximum, breaking ties randomly. |

Both temperatures follow `late + (early − late) × 2^(−ply / √N)` for the actual vertex count N. A 9×9 board has a nine-ply half-life. Choices within a move use the same ply and independent draws. The noise concentration is split equally between a uniform allocation and positive deviations above the mean of clipped log priors. Equal priors give a uniform allocation.

PUCT chooses each first visit. A visited root action with prior P and count below `√(forcedPlayouts × P × rootVisits)` takes priority. This follows [KataGo’s rule for existing children](https://github.com/lightvector/KataGo/blob/d91ea855110dae533f0aada947b2b7d78cc8a4e1/cpp/search/searchexplorehelpers.cpp#L153-L226). Forcing every unvisited action on a wide board could consume the entire budget.

### Visit reduction and surprise sampling

Both `train` and `selfplay` use the [same settings](../src/ai/runner/plan.rs). Training JSON puts them in `search.sampling`. New runs follow [KataGo’s public self-play configuration](https://github.com/lightvector/KataGo/blob/master/cpp/configs/training/selfplay1.cfg). Overrides apply to new games. An interrupted collection and live games keep their assigned plans. Matches and interactive play keep their original budgets.

| Field in `search.sampling` | CLI flag | Default |
| --- | --- | --- |
| `reduceVisits` | `--reduce-visits true` or `false` | `true` |
| `reduceVisitsThreshold` | `--reduce-visits-threshold` | 0.9 |
| `reduceVisitsThresholdLookback` | `--reduce-visits-threshold-lookback` | 3 searches |
| `reducedVisitsMin` | `--reduced-visits-min` | Cheap budget, 100 in the Go starters |
| `reducedVisitsWeight` | `--reduced-visits-weight` | 0.1 |
| `cheapSearchTargetWeight` | `--cheap-search-target-weight` | 0 |
| `policySurpriseDataWeight` | `--policy-surprise-data-weight` | 0.5 |
| `valueSurpriseDataWeight` | `--value-surprise-data-weight` | 0.1 |
| `useSearchValueSurprise` | `--use-search-value-surprise true` or `false` | `false` |

**Visit budget.** The [runner](../src/ai/runner/budget.rs) draws cheap or full at each non-forced action. Cheap searches use the cheap budget. A positive cheap target weight also enables full root exploration on those searches. For a full search, check the last three searches, including cheap ones and earlier choices in the same move. A seat’s lead is its mean probability of being ahead minus its probability of being behind across opponents. Take each seat’s minimum lead in that interval, then take the largest of those minima. This requires the same seat to stay ahead. Solo play skips this check.

When this lead exceeds the threshold, interpolate both visits and base weight by `((lead − threshold) / (1 − threshold))²`. With the Go defaults, a sustained lead of 0.95 moves one quarter of the way from 600 visits to 100 and from weight 1 to 0.1. The result is 475 visits and weight 0.775. The threshold must be in [0, 1), lookback positive and the minimum between 1 and the full budget.

**Sample selection.** [At game end](../src/ai/runner/weighting.rs), when total base weight is at least one, redistribute part of it as in [KataGo](https://github.com/lightvector/KataGo/blob/d91ea855110dae533f0aada947b2b7d78cc8a4e1/cpp/program/play.cpp#L2092-L2170). Each configured weight is in [0, 1] and the two configured surprise shares must sum to at most one.

- **Policy surprise** measures KL divergence from the search target to the prior used by search, including root temperature and noise. The policy share follows base weight times surprise. The unused fraction of each decision’s base weight also gets credit for surprise above 1.5 times the game’s weighted mean. This can select a cheap search even at zero base weight.
- **Value surprise** compares the short temporal target to the evaluator’s prediction before search. It averages KL over seat pairs and caps the result at 1. Set `useSearchValueSurprise` to compare the current search result directly. The value share follows base weight times value surprise. It scales down linearly when the weighted mean falls below 0.01 nats. Solo games have no pairwise value signal.

A separate random stream rounds each action’s resulting weight to an integer once. For example, 1.25 gives one copy 75% of the time and two copies 25% of the time. Each copy enters the replay window as one row. The move’s `trace.roots` array stores `copies` and a single `policy` per search. Zero-copy searches still supply future targets. Replay, validation and retraining use the saved counts. To collect one copy per full search and omit cheap ones, set `reduceVisits` to false and both surprise weights and `cheapSearchTargetWeight` to zero.

For example, add `"sampling": { "reduceVisitsThreshold": 0.95, "valueSurpriseDataWeight": 0 }` inside `search` to require a larger lead and use only policy surprise. The equivalent flags are `--reduce-visits-threshold 0.95 --value-surprise-data-weight 0`.

### How training examples are formed

Each search records its mean `pairwiseAhead` probabilities. Temporal score training also records each search’s mean `scores` in seat order when available. Standalone `selfplay` saves them by default. Use `--record-scores false` to omit them. The game records terminal `utilities`. Replay computes final points from the rules and moves. A decision is one non-forced action. Each sampled copy contributes one equally weighted row. Every search contributes once to earlier temporal targets, regardless of sample count. Recorded openings, random openings, automatic moves, recovery and chance events have no search values. See the [record format](../Architecture.md#self-play-records-and-replay).

**Policy.** Both PUCT modes [prune visits](../src/ai/selfplay/policy.rs) once per root action. For example, flat PUCT can compare site and color pairs during search. When choosing a site, pruning uses the site's prior, total visits and mean utility across all colors, including the initial evaluation of the site. [Self-play](../src/ai/selfplay/mod.rs) applies the configured move temperature to the retained counts to sample one action. The color choice gets its own search and policy target. The confidence adjustment only affects training. See the [pruning formula](../Architecture.md#deriving-targets).

Following [Goes](https://github.com/PratherConid/Goes/blob/c817ad98337f2106453feeec7073a69d37fb6736/ai/src/training/self_play.cpp#L276-L291), self-play adjusts the reduced root counts using a lower confidence bound (LCB) and saves the normalized probabilities. This procedure repeats at every genuine choice. Each [policy vector](../src/ai/runner/record.rs) follows legal action order, with zeros for unvisited or pruned actions. `--retrain` reuses these probabilities even when the learner changes its inputs.

For example, if a Go player chooses a site and then a color, the first policy covers sites and any legal pass. The second covers colors at that site. Even if only one simulation visited that site in the first search, the color search starts with its own budget. The forced Finish adds no vector.

**Policy loss.** The current policy learns the search distribution over legal actions. Set `training.policyWeight` or `--policy-weight W` to multiply its cross-entropy by a finite, nonnegative weight (default 1). The same weight applies to the `uniformPolicy` validation baseline. [Future actions](#future-actions) and [softened policies](#softened-policies) have independent weights.

Both current and future policy losses divide by `ln(T)`, where `training.policyLogFactor` or `--policy-log-factor T` sets the typical number of strong choices (default 8, any finite number greater than 1). With the defaults, a uniform current prediction over eight legal choices scores 1. Target entropy and the KL divergence used for surprise sampling remain in nats.

**Pairwise results.** All networks use the same [head](outputs.py) for `pairwiseAhead`. With P seats there are P(P−1)/2 pairs in order `(0,1), (0,2), …, (P−2,P−1)`. Each triple gives the probabilities that the first seat finishes ahead, tied or behind. The final label Z puts probability one on the actual result. Othello predicts one triple. For search, seat 0 gets P(ahead) − P(behind) and seat 1 gets the opposite. Solo Go has no pairwise or utility predictions. All seat-specific score and spatial targets still apply.

For each horizon, [Rust](../src/ai/runner/game_record/temporal.rs) starts with Z and works backward over searched decisions. At decision t, `Y[t] = f × search[t] + (1 − f) × Y[t+1]` with `f = 1 / (1 + c × N)`. Set `training.temporalHorizons` or `--temporal-horizons LONG MEDIUM SHORT` to change the coefficients for outcome and score targets. The default is `[0.176, 0.056, 0.016]`. They must be nonnegative and in descending order. A zero uses the current search alone. The value surprise sampler keeps its own fixed short horizon. A site and a color in the same move advance the recurrence separately. Each probability keeps the same position in the vector even when the acting seat changes.

| `--value-targets` or `training.valueTargets` | [Pairwise loss](batches.py) |
| --- | --- |
| `separate` (default) | Predict Z and the three horizons separately. Use cross-entropy for Z and KL divergence for each horizon. Export the primary `pairwiseAhead` prediction and the applicable final margin distributions and seat scores. The three temporal projections stay in the training checkpoint. |
| `blend` | Train one prediction against the equal mean of Z and all three horizons, following [Goes](https://github.com/PratherConid/Goes/blob/d6cc22a938b42d8e6c9257def534f68a9b5e13b1/ai/src/training/self_play.cpp#L123-L149). |
| `terminal` | Predict Z alone. |

In `separate` mode, `training.separateValueWeights` or `--separate-value-weights FINAL LONG MEDIUM SHORT` sets the four coefficients. Boards sums the weighted terms without rescaling them. The default and all three starters use `[0.25, 0.25, 0.25, 0.25]`. Each weight must be finite and nonnegative. The other modes ignore this setting.

As in [KataGo’s temporal loss](https://github.com/lightvector/KataGo/blob/d91ea855110dae533f0aada947b2b7d78cc8a4e1/python/katago/train/metrics_pytorch.py#L121-L136), subtracting the target distribution’s entropy from cross-entropy gives zero loss for a perfect prediction and leaves the gradient unchanged. Boards keeps its own coefficients because its other losses use different scales. KataGo combines a base coefficient of 1.2 with [default multipliers of 0.6](https://github.com/lightvector/KataGo/blob/d91ea855110dae533f0aada947b2b7d78cc8a4e1/python/train.py#L158-L159) for an effective 0.72 per head.

**Direct utility loss is off by default.** For Go with at least two seats, `training.auxiliaryTargets.utility` weights the [mean squared error](auxiliary.py) across seats. At `0`, training omits the head and its labels. Set it to `1` to train a tanh output per seat on that seat’s [realized terminal utility](../src/ai/runner/learner/labels.rs). In either case, search derives [expected utility](#game-utility) from `pairwiseAhead` and `scoreMarginDistribution`.

**Scores.** Go reports one predicted final point total per seat, including in solo games. Each target includes komi and all stone, territory and capture contributions under the game’s scoring weights. By default, the [network](outputs.py) takes the mean of each seat’s [score distribution](#score-distribution). These estimates feed analysis and the temporal score targets. Search computes utility from pairwise outcomes and margin distributions.

**Optional scalar regression.** `training.scalarScoreWeight` defaults to 0, which omits the linear score head and its loss. A positive weight W enables the head and uses its prediction for `scores`. The head learns points per vertex and multiplies by the number of real vertices N. For C stone colors, its loss is `W × sum(((predicted − final) × C/N)²)` over seats, using [Goes’ scaling and sum](https://github.com/PratherConid/Goes/blob/c817ad98337f2106453feeec7073a69d37fb6736/ai/src/train.cpp#L552-L558). Set W to 1 to restore the original regression loss. Switching between zero and a positive weight changes the network layout and requires a new run. Pass and ply-limit endings supply targets. An unscored ending contributes zero score loss.

Each outcome loss is averaged over pairs. The objective adds the normalized policy loss, the selected outcome loss, any score and margin losses, weighted ownership loss and the [auxiliary losses](#auxiliary-targets).

**Ownership.** For C Go stone colors, `2C + 1` classes distinguish neutral sites, stones by color and empty territory by color. Training and validation average ownership cross-entropy over real vertices and divide by `ln(2C + 1)`. A uniform prediction scores 1 on a fully labeled board. Missing labels contribute zero. The training objective multiplies the normalized loss by `training.ownership` (default 1). Goes uses squared ownership error and an additional point loss.

[Inference and ONNX export](networks.py) return site logits, extra action logits and the applicable `scoreMarginDistribution`, `pairwiseAhead` and `scores` outputs. The other heads stay in PyTorch training checkpoints.

### Future actions

Each future head predicts the **search policy** at a later non-forced choice from the current observation. Every head produces one logit per vertex and one per extra action. Offset zero is the ordinary current policy. Offset one uses exactly the target that the next choice would use as its current policy, even when that choice received zero training copies.

Set `training.auxiliaryTargets.futureActions` to a list of positive weights, one per future offset. All three Go starters set `[0.2, 0.1]`. Omitting the field or using `[]` disables the ordinary future heads. The [softened heads](#softened-policies) have their own settings.

When starting a run, `--future-actions '[0.2]'` predicts one choice and `--future-actions '[]'` disables the feature. The flag replaces just the list. If `auxiliaryTargets` is `null`, replace it with an object first. Each prediction uses the current observation and shares the policy features. Search and ONNX inference omit these predictions.

For example, a Go turn selects A, chooses a color and finishes. The next player selects B and finishes. Both Finish actions are forced. If the game ends there, the targets for K = 2 are

| Current search policy | +1 | +2 |
| --- | --- | --- |
| Sites before A | Colors at A | Sites before B |
| Colors at A | Sites before B | All zeros |
| Sites before B | All zeros | All zeros |

An action counts whenever the player had at least two legal continuations. An optional Finish counts, including a voluntary pass. A forced pass and a chance outcome do not count. A zero-copy search still counts once. This differs from [Go’s past-action input](#go-action-history), which records every serialized action.

At each offset, cross-entropy covers the actions legal **at that choice**, including legal actions with zero visits. Only the loss sees the later legal set. A choice without a search leaves its offset empty. Offsets past the end of the game are also empty. Both cases give zero loss and zero gradient, with the other offsets and weights unchanged.

### Softened policies

All three Go starters train three extra policy predictions on the same features. These [training-only heads](policy.py) run during fitting and validation. Search, self-play move selection and ONNX inference use only the ordinary current policy.

| Target | `training.auxiliaryTargets` field | Go starters | Disabled |
| --- | --- | --- | --- |
| Softened current search distribution | `softPolicy` | `8` | `0` |
| Softened future search distributions | `softFutureActions` | `[1.6, 0.8]` | `[]` |

Use `--soft-policy-weight 0 --soft-future-actions '[]'` to disable both. Each future list requires one positive number per offset, even for a single choice. The two lists can have different lengths. The model stores the lengths and the run saves the individual weights. Omitting a setting leaves the corresponding predictions disabled.

For a target distribution `p`, the [learner](policy_loss.py) uses [KataGo’s transform](https://github.com/lightvector/KataGo/blob/d91ea855110dae533f0aada947b2b7d78cc8a4e1/python/katago/train/metrics_pytorch.py#L594-L605). It computes `(p + 1e-7) ^ 0.25` and normalizes the result to sum to one.

All offsets use the saved search probabilities and legal set for the corresponding choice. Softening gives unvisited legal actions a small positive target and preserves the ordering among visited actions. An empty offset stays empty.

For the Go starters, the total policy loss per row is

```text
(CE_current + 0.2 × CE_next + 0.1 × CE_second
 + 8 × CE_soft_current + 1.6 × CE_soft_next + 0.8 × CE_soft_second) / ln(8)
```

Each CE is the cross-entropy of that head against its own target. All six share the divisor `ln(training.policyLogFactor)`. The softened coefficients are independent of `training.policyWeight` and `futureActions`.

For inspection, `boards-ai replay --input games.jsonl --future-actions 3` shows the current and next three targets without requiring a neural encoder. Each `policyTargets[row][offset]` lists `[action ID, probability]` pairs in legal order. Offset 0 is current and 1 is next. An empty list represents all zeros. With `replay --features --learner PATH/TO/run.json`, the longer of the two configured lists determines the last offset. Changing the head counts requires a new model. You can [reuse recorded games](#continue-initialize-or-reuse-data).

### Auxiliary targets

The [shared heads](outputs.py) supply [auxiliary losses](auxiliary.py) during fitting and validation. The loss terms below follow [KataGo’s target construction](https://github.com/lightvector/KataGo/blob/d91ea855110dae533f0aada947b2b7d78cc8a4e1/cpp/dataio/trainingwrite.cpp#L570-L615) and [loss scales](https://github.com/lightvector/KataGo/blob/d91ea855110dae533f0aada947b2b7d78cc8a4e1/python/katago/train/metrics_pytorch.py#L129-L323). Boards averages auxiliary losses for temporal scores and utilities over seats and those for outcomes over pairs. Final and temporal score targets include komi and capture contributions.

**To train without auxiliary heads**, set `training.auxiliaryTargets` to `null` or pass `--auxiliary-targets null`. The example below also blends the outcome targets into one prediction. This keeps ownership and final scores where applicable. Multiplayer Go always trains the pairwise margin distributions used in search.

```json
{
  "valueTargets": "blend",
  "auxiliaryTargets": null
}
```

Omit `training.auxiliaryTargets` or use `{}` for the [defaults](../src/ai/targets.rs) below. Supply just the fields you want to change. The command-line option `--auxiliary-targets JSON` replaces the object in the starter file. Settings resolve once for a new run. Use `replay --features --learner PATH/TO/run.json` to inspect its exact labels.

```json
{
  "futureActions": [],
  "softPolicy": 0,
  "softFutureActions": [],
  "futurePosition": [
    { "plies": 8, "weight": 0.25 },
    { "plies": 32, "weight": 0.0625 }
  ],
  "temporalScore": 0.0004,
  "utility": 0,
  "scoreStdev": 0.001,
  "shortScoreError": 0.00002,
  "shortValueError": 2,
  "varianceTime": 0.0003,
  "huber": {
    "temporalScore": 12,
    "scoreStdev": 10,
    "shortScoreError": 100,
    "shortValueError": 0.4,
    "varianceTime": 50
  }
}
```

Set scalar loss weights to zero to disable individual terms. For [future actions](#future-actions), use `[]` to disable all offsets. Explicit per-offset weights must be positive. Set `futurePosition` to `[]` to disable future boards, or list strictly increasing positive ply offsets with positive weights. Disabling `temporalScore` also disables `shortScoreError`. Only `separate` supports `shortValueError`. The positive thresholds in `huber` determine where each loss switches from quadratic to linear.

Use `network.headScales` to change how raw predictions map to target units. These positive multipliers default to `temporalScore` 20, `scoreStdev` 20, `shortScoreError` 150, `shortValueError` 0.25 and `varianceTime` 40. The weights above apply after scaling.

- **Future occupancy** predicts the stones or discs after each configured number of plies. A pass counts. Multiple action selections in one ply advance the board once. Offsets past the end use the final board. Each offset has C + 1 logits per vertex. Class 0 means empty and classes 1 through C name the colors. Cross-entropy includes only the game’s actual classes, even in mixed batches. Multiply by each offset’s weight, sum over offsets and vertices, then divide by `√N`.
- **Temporal scores** use the same three coefficients as the outcome horizons. The final points anchor the reverse pass. If a search lacks scores, as can happen with the uniform teacher, each horizon that depends on it is masked. A zero coefficient only needs the current search. Later complete targets stay valid. The temporal score loss sums Huber losses over horizons.
- **Score deviation** trains `scoreStdev` against the standard deviation of the predicted [per-seat distribution](#score-distribution). This target requires the per-seat distributions even when scalar regression is enabled.
- **Short-term error** predicts the squared error of the shortest horizon. For outcomes, use the probability of finishing ahead minus the probability of finishing behind for each pair. For scores, use each seat’s points. Detaching each residual keeps this loss from changing the prediction it measures.
- **Variance timing** predicts when each pair’s advantage changes. Sum the squared change from each search to the next, including the final result, multiplied by the number of search steps from the current position to the later estimate.

Without a learner, `replay --features` uses the default targets and shows `futureOccupancy` by ply offset, `varianceTime` by pair and, for scored games, `scores`, `scoreScale` and `temporalScores`. It also shows `scoreMargins` for scored games with pairwise margin targets. Temporal scores list seat totals in long, medium and short horizon order. A missing horizon is `null`. A row with no valid horizons is itself `null`. The learner derives histogram targets from points and error labels from its own predictions. Unscored endings mask all score terms. Othello supports future actions, spatial targets and pairwise results. Multiplayer Go models require the margin output. Use a fresh training run for the new layout.

#### Score distribution

For P seats, Go predicts P(P−1)/2 final margin distributions and, by default, P final point distributions. The target for pair `(i, j)` is `scores[i] − scores[j]` with `i < j`, in the same order as `pairwiseAhead`. For example, totals `[40, 32.5, 47.25]` give margins `[7.5, −7.25, −14.75]`. The totals include komi and all points awarded for stones, territory and captures. Resignation penalties affect rank and utility separately. Solo games have no margin targets.

Two seats’ individual distributions do not tell us how their scores vary together. The [histogram head](score_distribution.py) learns the margin distribution directly. All seats and pairs share the board and bin projections. Each has its own component predictions and mixture weights.

By default, PyTorch and ONNX return `scores[i] = sum(p[i, b] × center[b])` over the bins of seat i’s total. Bin centers are already in points. Linear interpolation preserves the mean of in-range labels. The outer bins absorb out-of-range scores, so reported means stay within the bin range even for games with many captures. Positive `scalarScoreWeight` selects the unbounded regression output instead and lets inference skip the per-seat mixtures.

| Setting | Default | Effect |
| --- | --- | --- |
| `encoderOptions.scoreRadius` | `encoderOptions.nBound + 60` | Radius R gives 2R one-point bins from −R + 0.5 to R − 0.5. |
| `network.scoreChannels` | Half of `width`, rounded up | Width of the hidden layer shared across bins, seats and pairs. |
| `network.scoreComponents` | 6 | Components per seat or pair. Set to 1 for a single distribution without a mixing layer. |

All three settings take positive integers. The 128-channel starters use 64 hidden channels and six components, following [KataGo’s b10c128 settings](https://github.com/lightvector/KataGo/blob/d91ea855110dae533f0aada947b2b7d78cc8a4e1/python/katago/train/modelconfigs.py#L168-L196). Increasing the radius adds work per batch without adding parameters. Changing the architecture requires a new training run. You can [reuse saved trajectories](#continue-initialize-or-reuse-data).

The PDF loss uses cross-entropy. The CDF loss sums squared cumulative probability errors over bins. Both average over pairs for the margin heads and over seats for the point distributions. Their weights are finite, nonnegative fields of `training` and apply even with `auxiliaryTargets: null`.

- `training.scoreMarginPDF` and `training.scoreMarginCDF` each default to 0.02. Override them with `--score-margin-pdf` and `--score-margin-cdf`. Multiplayer Go requires at least one positive weight so search gets a trained margin distribution.
- `training.scorePDF` and `training.scoreCDF` each default to 0.02. Override them with `--score-pdf` and `--score-cdf`. Setting both to zero removes the seat histograms and `scoreStdev`. Go then requires a positive `training.scalarScoreWeight` or `--scalar-score-weight` to provide point predictions.

#### Utility error from margin bins

Boards subtracts the full point totals before binning. Search averages the [score curve](#score-center) over the predicted margin bins. That sum is exact for the discrete distribution. Encoding a real margin introduces two approximations, even if the network predicts the target perfectly.

The examples below use two seats, 13×13, the default utility weights, disabled score centering and a model with `nBound = 169`. The default radius of 229 gives 458 bins.

- **Interpolation in points.** A margin of +7.25 puts 25% of the target on +6.5 and 75% on +7.5. This preserves the mean margin. Averaging the two bins’ arctangents gives a utility about 0.000021 lower than using +7.25 directly. A tie splits evenly between −0.5 and +0.5, so the two terms cancel exactly.
- **Clipping at the endpoints.** Margins outside [−228.5, +228.5] go entirely into the nearest end bin. A +300 win receives the same target as +228.5, reducing the winner’s projected utility by about 0.00855. The clipping error alone is at most 0.0361 per seat in this example, even for arbitrarily large margins.

Increasing `encoderOptions.scoreRadius` reduces clipping while keeping the one-point spacing. Neither approximation changes the rank labels, recorded scores, terminal utility or the labels for the optional scalar score and utility heads.

#### Why omit score parity?

Under ordinary two-player area scoring, before komi, the margin and total credited area have the same parity. A 25-point board can split 14–11 or 7–18. The margins are both odd, while each seat’s points change parity. [KataGo’s parity feature](https://github.com/lightvector/KataGo/blob/d91ea855110dae533f0aada947b2b7d78cc8a4e1/cpp/neuralnet/nninputs.cpp#L2682-L2743) is useful for the margin. In generalized Go, neutral points change the credited area, komi shifts the margin and custom coefficients can award fractional points. Board size alone gives no universal parity rule.

### Sampling and validation

The optimizer learns from the **training set**. The **validation set** measures prediction errors on games withheld from the optimizer. `training.validation` defaults to 0.15. All three Go starters set it to 0.05. With 500 new games that each produce examples, Boards uses 475 for training and 25 for validation. Set it to `0` to use all new games for training.

The [splitter](../src/ai/runner/training/data/splits.rs) shuffles new games using the seed and iteration number. All decisions from one game stay together. Separate games on the same board can be in different sets. Imported snapshots keep their existing assignments. The trainer skips validation when there are no validation rows.

The [window schedule](../src/ai/runner/training/data/schedule.rs) follows [Goes](https://github.com/PratherConid/Goes/blob/c817ad98337f2106453feeec7073a69d37fb6736/ai/src/train.cpp#L454-L465). The same threshold starts training and sets the smallest replay window. Use these fields in `training` or pass the corresponding flags on a new run or resume.

| JSON field | Command line | Default | Effect |
| --- | --- | ---: | --- |
| `minRows` | `--min-rows` | 2048 | Positive number of training rows required before the first fit. |
| `expandWindowPerRow` | `--expand-window-per-row` | 0.4 | Initial growth per extra row. Set to zero for a fixed window. |
| `taperWindowScale` | `--taper-window-scale` | 50000 | Positive row scale. A larger value keeps the initial growth rate for longer. |
| `taperWindowExponent` | `--taper-window-exponent` | 0.65 | Positive exponent. Values below one slow growth over time. One gives linear growth. |

For the window calculation, count all network-generated training rows plus at most `minRows` uniform training rows. Let `x` be the number above the threshold, `s` the scale, `e` the exponent and `r` the initial growth rate. The target is `floor(minRows + r × ((s + x)^e − s^e) / (e × s^(e−1)))`. With the defaults, a uniform opening of 20,000 rows yields a 2,048-row window. After another 10,000 rows from the network the window grows to 5,919. A fixed uniform teacher keeps the window at `minRows`. A warm start counts network rows from the beginning.

The [replay window](../src/ai/runner/training/data/retention.rs) selects the newest training rows in completion order. It keeps a separate validation window of up to `max(1, round(windowRows × validation))` rows when validation is enabled. The oldest retained row can fall between searches of one move or between copies of one search. The original game and its split remain available if the window later grows.

In each `metrics.jsonl` entry, `dataset.totals.training` includes the subset `uniform`. `validation` counts held-out rows separately. `dataset.windowRows` is the target after the opening threshold, and `dataset.retained` gives the actual row counts in each split. `dataset.rows` contains one eligible row count per newly archived game in file order. `dataset.validationGames` lists the run-local completion numbers held out from that collection, starting at zero across the run. This index lets the trainer rebuild an earlier window without saving repeated snapshots of overlapping games.

The [sampler](../src/ai/runner/training/sampling.rs) draws directly from the retained training split, with replacement. With the default `sampleBy: "decision"`, every retained copy of a decision has the same probability. With `"game"`, each eligible game has the same probability, then each retained copy in that game has the same probability. Source weights affect which games enter the window. For example, if two sources contribute 90 and 10 retained training decisions, decision sampling draws from them with probabilities 90% and 10%. Rust uses SplitMix64 for the sampling stream and saves its position at each commit. [Grid augmentation](#grid-augmentation) leaves this stream unchanged.

Every collection earns `samplesPerFresh × min(freshTrainingRows, windowRows)` samples. Before the training threshold, `windowRows` is zero. The Go starter runs use a multiplier of 4, so each iteration draws `min(4 × freshTrainingRows, 4 × windowRows, steps × batch)` samples with replacement. A window of 2,048 rows caps the draw count at 8,192 even if the collection produced more than 2,048 training rows.

`training.batch` counts sampled action rows. The [Rust training loop](../src/ai/runner/training/fit.rs) stops at `steps` or the row allowance, with a partial final batch when needed. In `metrics.jsonl`, `training.sampleLimit` records the row allowance before the step cap and `training.samples` counts the rows used. The [sampler](../src/ai/runner/training/sampling.rs) carries fractional credit across iterations. Unused whole rows expire at the step limit.

Set `training.ownership` to control the ownership loss coefficient.

### Optimizer

`training.optimizer` defaults to `"sgd"` for every game. Boards uses [PyTorch SGD with ordinary momentum 0.9](optimizer.py), the default update in [KataGo’s PyTorch trainer](https://github.com/lightvector/KataGo/blob/d91ea855110dae533f0aada947b2b7d78cc8a4e1/python/train.py#L947-L955). Each step adds the regularized gradient to 90% of the previous momentum buffer, then subtracts the learning rate times that buffer from the weights.

The Go starters set `learningRate` to 0.00384. Boards takes a [mean](batches.py) of per-row losses. For 128 rows before clipping, this matches [KataGo’s base SGD rate](https://github.com/lightvector/KataGo/blob/d91ea855110dae533f0aada947b2b7d78cc8a4e1/python/train.py#L1238-L1249) of 0.00003 on the summed loss.

The learning rate defaults to 0.001 when omitted and stays independent of batch-size overrides. After each successful fit, Boards multiplies it by `training.decay`. The default of 1 keeps the rate constant across iterations. Set a multiplier between 0 and 1 to reduce it. `averageDecay` controls model averaging per update.

Both optimizers apply `weightDecay` to linear weights, convolution kernels and normalization scales, and `biasDecay` to additive biases. SGD adds L2 regularization before momentum. Boards uses a single weight coefficient, initially 0.00003 from [KataGo’s earlier L2 setting](https://github.com/lightvector/KataGo/blob/7062ac86328335727b6b526637819fdb8a183c14/python/model.py#L1646-L1650). AdamW decays the parameters separately from the gradient update. Both coefficients must be finite and nonnegative. Zero disables decay for that group.

To use AdamW with the previous Go settings, pass `--optimizer adamw --lr 0.001 --weight-decay 0.005` on a new run. Explicit rates in the config still apply when only the optimizer is overridden. [Resume](#continue-initialize-or-reuse-data) preserves SGD momentum or AdamW moments. Use `--warm-start` to change optimizers while keeping the network weights.

### Gradient clipping

Before each optimizer step, the [learner](optimizer.py) clips the global gradient L2 norm at `training.gradientClip × √P`. It counts the live model’s trainable parameters `P` once, including biases and training-only heads. The limit stays constant across batch sizes and learning rates. Set the positive finite coefficient in the run JSON or with `--gradient-clip`.

The [default coefficient](../src/ai/runner/training/settings.rs) is `0.01`. For a model with 4 million trainable parameters, the global norm limit is `0.01 × √4,000,000 = 20`.

In `metrics.jsonl`, `training.gradientNorm` records the parameter count (`parameters`), the resulting cap (`limit`), the pre-clipping mean and maximum, and the number and fraction of steps clipped.

### Training metrics

[Training metrics](metrics.py) and the [Rust reports](../src/ai/runner/training/metrics.rs) include mean loss over sampled rows, mean step loss, head sums, batch sizes, total and distinct decisions drawn, gradients, clipping and the binding limit. Validation holds out whole games and evaluates the same sampled distribution, including repeated copies. Distinct decisions count each searched action once, even if several copies were drawn. `metrics.jsonl` reports errors overall and by size, prefix length and game phase. `phase.early`, `phase.middle` and `phase.late` group the first, middle and last thirds of the searched continuation, including cheap searches when locating each decision. `pairwiseAhead` measures the primary prediction’s cross-entropy against the final pair results. `valueShort`, `valueMedium` and `valueLong` report the KL divergence from each temporal target to its prediction. The `Final` suffix reports cross-entropy against the actual outcome. Training’s `headSums.pairwiseAheadLoss` tracks the pairwise term used in the objective. `headSums.scorePDF` and `headSums.scoreCDF` track losses for per-seat distributions. The corresponding margin keys are `scoreMarginPDF` and `scoreMarginCDF`. `headSums.score` appears only with scalar regression. The components of `auxiliaryLoss` are `utility`, `futureActions`, `softPolicy`, `softFutureActions`, `futurePosition`, `temporalScore`, `scoreStdev`, `shortScoreError`, `shortValueError` and `varianceTime` when applicable. These already include their loss coefficients.

In `metrics.jsonl`, `dataset.summary.prefixes["0"]` describes rows at an empty draft from the latest collection. For each prefix length, `rows` counts training examples and `entropySum` sums policy entropies in nats. `targetCoverage` is the fraction of legal actions with positive target probability (`positive` divided by `legal`). The [coverage report](../src/ai/runner/training/data/coverage.rs) lists fresh, retained training and retained validation game counts in `dataset.coverage.sources`. The pair `(run, source)` identifies a source even when combining recorded games from different runs.

### Paired evaluation

Both `boards-ai match` and paired training evaluation check that every possible game in the match sources has exactly two seats. Each model must cover those sources. By default matches use the training sources. For mixed seat counts, set `evaluation.sources` to a separate list of [source declarations](#game-configuration-generators), for example `[{"gameConfigGenerator":"go-9x9.json"}]`. The same list applies when you pass the original training file or the saved `run.json` to `match`.

Set `evaluation` to `null` to skip paired matches during training. You can still run `match` later with a two-seat generator such as `--config training/go-9x9.json`.

By default, evaluation divides the pairs evenly across the evaluation sources, assigning any remainder in source order. Training weights do not affect this schedule. Set `evaluation.pairsBySource` to an explicit array such as `[4, 2, 2]` for eight pairs over three sources. Every source needs at least one pair. Set `evaluation.reuseOpenings` to false to advance the match seed each iteration. It defaults to true.

Each pair reverses seats on the same setup and opening. A game with no player decisions is automatic. An automatic game excludes the whole pair, as does a pair in which one player never chose a move. Each non-forced MCTS action counts as one decision. Direct samplers and external engines count one per move. `scheduledPairs`, `pairs`, `excludedPairs`, `automaticGames` and the two players’ `decisions` distinguish scheduled games from evidence. An incomplete comparison is inconclusive and cannot promote. A changed opponent file fails verification even if its interface still matches.

[Promotion](../src/ai/runner/training/promotion.rs) scores eligible pairs using one point per win and half per draw. `confidencePenalty` multiplies the pooled standard error of pair means (`pairedSE`) and subtracts it from the score before checking each threshold. Every comparison must pass. [Results](../src/ai/runner/evaluate.rs) also show scores by source and seat. `fixedMixSE` estimates uncertainty conditional on the scheduled source mix when all pairs qualify and every source has at least two pairs. It is diagnostic. Reserve independent openings for final comparisons. Timing and numerical differences can affect search even at a fixed seed.

### Model metadata

ONNX stores the model specification under `boards`, including the resolved [`gameConfigMatcher`](#game-configuration-matchers) and [`utility`](#game-utility) settings. The PyTorch export carries the same fields under `spec`. The [same Rust code](../Architecture.md#model-discovery-and-the-ui) checks the predicate for the dropdown and the selected network. Input widths, vertex bounds and CNN grid geometry belong to the encoder. The selected network checks the actual board when used.

Training exports include a separate `boards.training` field with the cumulative number of sampled action rows in `drawsThisRun` and flags for offline training and warm starts. Warm-start weights can include earlier experience. Only `boards` affects matching. To read an exported file with the training environment, run

```powershell
& $python -B -c "import json,onnx,sys; m=onnx.load(sys.argv[1],load_external_data=False); print(json.dumps({p.key:json.loads(p.value) for p in m.metadata_props if p.key in ('boards','boards.training')},indent=2))" "$run\models\000001.onnx"
```

### Train on Cleg presets

This example draws from three existing [Cleg programs](../public/board_presets/) with equal probability and targets 90 completed games. It reuses the Go rules and training defaults from the first run. It embeds the programs in the settings file so you can move that file or edit a preset later without changing a run in progress.

```powershell
New-Item -ItemType Directory -Force -Path checkpoints | Out-Null
$cfg = Get-Content training/go-run.json -Raw | ConvertFrom-Json
$presets = 'rect_7_7_to_13_13', 'decorated_rect_13_13_0.3', 'randConnBishopOrtho_rect_13_13_0.1'
$programs = @(foreach ($name in $presets) {
  [IO.File]::ReadAllText((Join-Path $PWD "public/board_presets/$name.cleg")).Trim()
})
$game = Get-Content training/go.json -Raw | ConvertFrom-Json
$game.board.source = @{ kind = 'weightedChoice'; values = $programs; weights = @(1, 1, 1) }
$cfg.sources.gameConfigGenerator = $game
$cfg.gameConfigMatcher.board = @{ cleg = $programs }
$cfg.search.games = 90
$cfg.encoderOptions.nBound = 2 * 13 * 13
$path = Join-Path $PWD 'checkpoints/graphs.json'
[IO.File]::WriteAllText($path, ($cfg | ConvertTo-Json -Depth 12), [Text.UTF8Encoding]::new($false))
& $runner train --python $python --config $path --run checkpoints/graphs
```

This model accepts new seeds of those programs. To accept a fixed 9×9 rectangle as well, append `"rectB(9, 9);"` to `gameConfigMatcher.board.cleg`. A random rectangle that produces a 9×9 board has a different program identity.

## Run the native tools directly

```powershell
$lab = ".\checkpoints\manual"
New-Item -ItemType Directory -Force -Path $lab | Out-Null
& $runner describe --config training/go.json --encoder go-graph-v13 --n-bound 169 --past-occu 8
& $runner selfplay --config training/go.json --model uniform --n-bound 169 --past-occu 8 --games 8 --visits 48 --seed 431 --output "$lab\games.jsonl"
& $runner replay --input "$lab\games.jsonl"
& $runner replay --input "$lab\games.jsonl" --audit training/go.json
& $runner replay --input "$lab\games.jsonl" --extract 0 "$lab\review.json"
& $runner selfplay --config "$lab\review.json" --branch 3 --model uniform --games 4 --output "$lab\branches.jsonl"
& $runner selfplay --config training/go.json --python $python --model "$run\models\000001.pt" --games 12 --workers 2 --games-per-worker 3 --batch-size 6 --output "$lab\network.jsonl"
& $runner match --config training/go.json --python $python --model "$run\models\000001.onnx" --against score-atari --visits 64 --games 60 --opening 4 --output "$lab\match.jsonl"
& $runner evaluate "$lab\match.jsonl"
```

Standalone `selfplay` defaults to `--model uniform`. Use `--model default` to request the game's usual evaluator, or supply a registered ID or checkpoint path. Each invocation generates `--games` games with one evaluator. The Rust trainer coordinates the switch between iterations.

`describe`, `selfplay` and `replay` accept `--encoder-options JSON` or any combination of the Go flags `--past-occu N`, `--past-action N` and `--n-bound N`. An individual flag overrides just its field, so changing a history depth during replay keeps the recorded bound. These flags configure the learner. A teacher always uses its own saved inputs. With no encoder flags, standalone self-play inherits a neural teacher’s settings or uses the game's defaults for a built-in teacher. Paired matches have no learner.

`describe` prints the input and output layouts in `spec.layout`. With a training JSON or a saved `run.json`, it inherits the encoder settings, grid, matcher and utility settings. Explicit command-line options take precedence. For a standalone game or source generator, pass `--game-config-matcher <JSON>` to check all sources against a shared predicate. Without a matcher, the standalone command describes tensors only and all sources must already have the same layout. Supply a grid or vertex bound for per-game Cleg programs. They are parsed without executing a random draw. A fixed primary graph can provide its size if the bound is omitted.

Use `--config "$run\run.json"` on `selfplay`, `match` or `describe` to reuse a run’s sources. The [CLI](../src/ai/runner/cli.rs) reserves the top-level `settings` key for saved runs and validates the run before reading its sources. Self-play draws once per game. Matches draw once per pair unless `evaluation` specifies a schedule, in which case they use its exact pair quotas. The same selection applies to an original training JSON. The standalone command still controls game count, search settings and players. `replay --audit "$run\run.json"` reproduces the selection for each record.

Runner outputs are created exclusively. Choose new names when repeating a command. Use `--run` and `--start-index` or sorted `--indices` to give independently recorded self-play tasks unique IDs. The default split names are `train` and `match`. For equal-time matches replace `--visits` with `--ms`. The runner gives each worker one timed game and still batches across workers. Match game counts and starting indices must be even. Use `--opening 0` to let players act from the start. `rawOutcomes` includes every terminal game. Run `boards-ai evaluate MATCHES.jsonl` to score eligible pairs.

- Pass a game configuration generator or a saved game directly to `--config`. For a saved game in `sources`, use `{"savedGame":"position.json"}`. A saved game uses the selected head, or a node specified by `--branch`. This restores the actual path, including chance, automatic moves and repetition history. Earlier moves receive no new targets. All current games can play with their [registered built-ins](../Readme.md#built-in-evaluators). Sampling algorithms are available in matches only. The Othello shortcut `--sizes 6,8,6x8` draws uniformly from the listed sizes.
- [Cleg generators](go.json) specify `game`, `board` and `rules`. Use `"kind": "cleg"` in the board object with `"sampling": "per-game"` or `"sampling": "fixed"` plus a 32-bit `seed`. For Quantum Go supply its ordinary configuration fields under `rules`, excluding the board and game ID. For Dots and Boxes use `"rules": {"selector": "(all quad)"}`. For graph Chess and Amazons use their graph settings and optionally `"randomized": true`. A separate stream controls opening or face generation. A failed setup reports the task and seed.
- **Replay** checks the played path, actors, search budgets, chance outcomes and terminal supervision. It checks each policy against the legal actions and verifies that its probabilities sum to one. The saved board and events are sufficient. `--audit` also reconstructs the start from its source. `--future-actions K` shows the [current and next K search policies](#future-actions) for each training row, including games without an encoder. `--features` reconstructs vertex and global observations from the recorded encoder and options and lists `policyTargets[row][offset]` as `[action ID, probability]` pairs. Standalone replay supplies graph topology. `--past-occu N` and `--past-action N` override the respective depths for that replay. `--encoder ID` starts from that encoder's defaults. `--learner run.json` uses the specified run's exact contract, including its grid and geometry for a CNN. Use this flag on its own without encoder overrides. `--extract` writes a normal game JSON file for the Boards UI.
### Inference workers and GPUs

The runner defaults to two search workers and one game per worker. Each game runs on one thread. With `--workers 2 --games-per-worker 3`, each thread can switch among three independent games while waiting for neural predictions. Timed matches always use one game per worker. You can change these flags when resuming training.

Set `--nn-server-threads N` for the number of concurrent inference workers **per neural player**. The default is one. Each has a Rust thread, a resident Python process and its own model copy. Multiple workers on one device use additional memory. A match between two networks starts two independent pools.

By default all workers use `--device` (`cpu` or `cuda`). With `--device cuda`, `--selfplay-gpus 0,1` assigns workers to visible CUDA devices in round-robin order. Specify at least as many workers as list entries. Indices follow `CUDA_VISIBLE_DEVICES`. The learner stays on the default CUDA device. Automatic promotion matches and export checks still use CPU. A standalone ONNX match on CUDA requires the CUDA execution provider.

With `--selfplay-gpus 0,1 --nn-server-threads 4`, the four inference workers use devices 0, 1, 0, 1. You can change these flags when resuming. Uniform games need no inference workers.

Each game can have one pending request. Workers take ready rows from a shared FIFO for their model. A worker starts as soon as one request is ready, without waiting for a full batch. Requests with identical inputs occupy separate rows. `--batch-size` caps rows per batch, and `--batch-mib` caps packed input bytes per batch (default 32 MiB). A row that would overflow the batch stays first in line. The optional `--inference-timeout-ms` applies to loading a model or exchanging one batch, excluding idle time. Keep total AI parallelism on this laptop [below 16](../Architecture.md#contract-checks), including library threads.

The `inference` report gives per-model totals and a `workers` array in assignment order. `evaluated` counts rows, `batchSizes` counts batches by size and `meanQueueUs` averages the delay before each row starts evaluation. `forwardUs` includes packing, transport and inference. The total sums overlapping worker times. Use `playingSeconds` for elapsed play or `seconds` to include model loading.

Tune `--nn-server-threads` and `--batch-size` together. A worker that takes a large batch can leave few requests for the others. Compare evaluations per second, elapsed play time and the `batchSizes` distribution on the intended workload. Task seeds stay fixed, but batch shapes can change floating-point results enough to alter a search. Use `--batch-size 1` to isolate that effect when debugging.

### Go CNN on a server with about 100 CPU cores and two GPUs

Use this command on a **Linux server with roughly 100 CPU cores and two CUDA GPUs**. The 128 search workers run up to four games each, for 512 concurrent games. Each GPU runs two inference workers, each with a batch limit of 128. The learner trains on GPU 0. Keep the trainer running across iterations so unfinished games can continue after each update.

For a **24-hour active-time budget**, run the command under a detached supervisor that enforces the budget. The large iteration limit lets the supervisor control the duration. If launching directly, choose a practical `--iterations` limit and a fresh run directory. The command alone has no time limit.

```sh
cd /workspace/Boards
CUDA_VISIBLE_DEVICES=0,1 ./target/release/boards-ai train \
  --python /workspace/Boards/.venv/bin/python \
  --run /workspace/Boards/checkpoints/go-cnn/run \
  --config training/go-cnn-run.json \
  --device cuda --selfplay-gpus 0,1 --nn-server-threads 4 \
  --workers 128 --games-per-worker 4 --batch-size 128 \
  --iterations 1000000 --verbosity 2 --progress-seconds 30
```

Keep any supervisor scripts and console logs alongside the run directory, for example in `/workspace/Boards/checkpoints/go-cnn`. A supervisor can read `run/trainer/state.json` for the last committed iteration. Use `tail -F run/metrics.jsonl` to follow the iteration reports. Pausing the whole process group keeps live games in memory. To restart an exited trainer, replace `--config training/go-cnn-run.json` with `--resume` and keep the same `--run` path.

## Publish an export

The commands below copy the last permanent export for the Go starters. With evaluation enabled, they copy the current promoted incumbent when one exists, even between scheduled saves. The files under `checkpoints/` and `models/` stay inside Boards and out of Git. Use the `.pt` export for standalone native self-play and the `.onnx` export for interactive inference. The ONNX file contains its metadata and weights. It has no companion files.

```powershell
$state = Get-Content "$run\trainer\state.json" -Raw | ConvertFrom-Json
$settings = (Get-Content "$run\run.json" -Raw | ConvertFrom-Json).settings
$iteration = if ($null -eq $settings.evaluation) { $state.exported } else { $state.incumbent }
if ($iteration) {
  $relative = if ($null -eq $settings.evaluation) { "models\{0:D6}.onnx" -f $iteration } else { "trainer\incumbent.onnx" }
  $source = Join-Path $run $relative
  New-Item -ItemType Directory -Force -Path models | Out-Null
  $name = "{0}-i-{1:D6}.onnx" -f (Split-Path $run -Leaf), $iteration
  Copy-Item -LiteralPath $source -Destination (Join-Path "models" $name)
}
```

You can use descriptive filenames and organize exports in any subfolders of `models/`. The server and terminal scan recursively at startup and read the game from each export. Restart the process after installing files. For browser inference, select the export in **Games → Import AI resources → Import browser networks**. Matching uses the game contract and content ID. The model file stays on the host running inference.

## Benchmark Go checkpoints against KataGo

The [KataGo network catalog](https://katagotraining.org/networks/) lists 63 `kata1-b6c96` networks from the historical g170 run. They provide opponents at different stages of training.

Find the Boards checkpoint’s `iteration` in the run’s `metrics.jsonl`. To match self-play data, choose the [KataGo filename](https://github.com/lightvector/KataGo/blob/master/SelfplayTraining.md#asynchronous-training) whose `d` is closest to `dataset.totals.training` (rows generated for training). To match training samples including replay, choose the `s` closest to `training.totalSamples`. Both counts are cumulative. If the two choices differ, play both opponents using the same openings, color swaps, rules and visits per move, and report which count each match uses.

Run this from the Boards root in PowerShell with [curl 8.10 or newer](https://curl.se/docs/optionswhen.html). It downloads the **Network File** links (about 300 MiB total) into a Git-ignored directory. Keep the `.txt.gz` files compressed. Rerunning the command skips existing files.

```powershell
$dir = 'external_engines/katago_models/kata1-b6c96'
$page = curl.exe -fsS --retry 3 https://katagotraining.org/networks/
$pattern = 'https://media\.katagotraining\.org/uploaded/networks/models/kata1/kata1-b6c96-s\d+-d\d+\.txt\.gz'
$urls = [regex]::Matches(($page -join "`n"), $pattern).Value | Sort-Object -Unique
if ($urls.Count -ne 63) { throw "Expected 63 networks, found $($urls.Count)" }
New-Item -ItemType Directory -Force -Path $dir | Out-Null
curl.exe -fsS --retry 3 --parallel --parallel-max 3 --remote-name-all --output-dir $dir --skip-existing --remove-on-error $urls
if ($LASTEXITCODE -ne 0) { throw 'KataGo download failed' }
```

### Run parallel matches against KataGo

**Use square boards only when matching Boards against `kata1-b6c96`.** The [archived g170 self-play configurations](https://katagoarchive.org/g170/selfplay/index.html) for these networks sample side lengths from 7 through 19 with `allowRectangleProb = 0.00`. The graph and standard CNN starters support squares from 7×7 through 13×13. The mixed CNN supports squares from 9×9 through 15×15.

Build `boards-ai` and install the [Python dependencies](#first-run). Use a KataGo executable with the [JSON analysis protocol](https://github.com/lightvector/KataGo/blob/master/docs/Analysis_Engine.md). Pass a Boards `.pt` or `.onnx` checkpoint to `--model` and one downloaded network to `--against-katago`. This option replaces `--against`. Use `--katago-bin PATH` if `katago` is outside `PATH`.

This Linux example uses a server with about 100 CPU cores and two GPUs. Run from the repository root with a CUDA build of KataGo. Substitute your checkpoint paths and choose a new output filename for each match.

```sh
runner=./target/release/boards-ai
model=checkpoints/go-cnn/run/models/000672.pt
opponent=external_engines/katago_models/kata1-b6c96/kata1-b6c96-s69427456-d10051148.txt.gz
out=checkpoints/go-672-vs-kata1-d10051148.jsonl

CUDA_VISIBLE_DEVICES=0,1 "$runner" match \
  --config training/go-benchmark.json --python .venv/bin/python \
  --model "$model" --device cuda --selfplay-gpus 0 --nn-server-threads 2 \
  --against-katago "$opponent" --katago-gpu 1 \
  --workers 16 --games-per-worker 4 --batch-size 64 \
  --games 64 --opening 4 --seed 431 --visits 256 --output "$out"

"$runner" replay --input "$out" --audit training/go-benchmark.json
"$runner" evaluate "$out"
```

The [benchmark configuration](go-benchmark.json) fixes a 9×9 board, area scoring, zero komi, situational superko and no suicide. For another size, copy the file, change `board.source` to a supported square such as `rectB(13, 13);`, and use that file for both `--config` and `--audit`. The runner requires ordinary two-player Go with voluntary passes, no placement or ply limits and a komi difference from −400 to 400 in half-point increments. It rejects incompatible rules and KataGo warnings about substitutions.

Boards draws 32 four-ply openings and plays each twice with colors reversed. Boards enforces legality and scores both games. Each side gets the same visit budget per searched move. KataGo needs at least two visits to rank a move. Boards starts a fresh search for each move. KataGo analyzes the whole played line and returns its first-ranked move. Equal visit counts need not take equal time.

Up to 64 games can advance concurrently. Boards batches its own predictions on GPU 0. A single [KataGo process](katago-analysis.cfg) on GPU 1 handles one search per active game, with one search thread per position. `--batch-size` caps both engines’ neural batches. For a timed match, replace `--visits 256` with `--ms` and a millisecond budget. Timed matches use one game per worker. `--inference-timeout-ms` limits a single model load, Boards inference batch or KataGo query.

For a quick CPU check on Windows, use `$runner` and `$python` from [First run](#first-run) and point `--katago-bin` at your CPU build.

```powershell
$opponent = "external_engines/katago_models/kata1-b6c96/kata1-b6c96-s69427456-d10051148.txt.gz"
$out = "checkpoints/go-katago-check.jsonl"
& $runner match --config training/go-benchmark.json --python $python `
  --model checkpoints/go-cnn/run/models/000672.onnx --against-katago $opponent `
  --katago-bin external_engines/katago-cpu/katago.exe --workers 1 --games-per-worker 2 `
  --games 2 --batch-size 2 --visits 8 --output $out
& $runner replay --input $out --audit training/go-benchmark.json
& $runner evaluate $out
```

Each JSONL record includes the players, opening, moves, visit counts and result. Replay checks the recorded game without launching either engine. In `evaluate`, `overall` reports wins, draws, losses and score for `--model`. `bySeat` gives its score as Black and White. `pairedSE` measures uncertainty across [opening pairs](#paired-evaluation). Check `excludedPairs` before comparing checkpoints.
