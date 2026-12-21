# Self-play and training

Use [the play instructions](../Readme.md#using-a-neural-model) if you already have a Boards ONNX model. Python is needed for training and native neural self-play. Browser, terminal and server play use the exported model directly.

Start training with `boards-ai train`. The [Rust trainer](../src/ai/runner/training/mod.rs) owns configuration, generation, replay, sampling, validation, checkpoint publication and promotion. It keeps a [PyTorch learner](learn.py) alive across iterations for neural operations. A separate [prediction worker](serve.py) runs one forward pass per inference batch. Self-play loads PyTorch weights into the [same network](architectures.py) that the optimizer trains. Promotion matches load the ONNX export. See [the inference contract](../Architecture.md#the-inference-contract) and [open issues](../Issues.md#ai-search-and-training).

[First run](#first-run) · [CNNs](#convolutional-go) · [Run files](#run-files-and-recovery) · [Settings](#configure-a-run) · [Native commands](#run-the-native-tools-directly) · [Deployment](#publish-a-promoted-export)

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
& $runner train --python $python --config training/go-run.json --run $run
```

To train Othello, use `--config training/othello-run.json` and a different run directory. The [Othello starter](othello-run.json) evaluates candidates against Position and mobility on 6×6, 8×8 and 8×10. Start with CPU. Pass `--device cuda` with a CUDA-enabled PyTorch installation to use a GPU for training and PyTorch self-play. Export checks and automatic promotion matches use CPU ONNX Runtime. No download of a trained model is required. The tests check exported models against real replay data. With Node 24 and `npm ci` they also exercise the [WASM client](../src/ai/inference.ts).

The [small Go run](go-run.json) starts with 32 games of uniform MCTS across [random rectangles](go.json) and the default 9×9 board. It replays every event in Rust, trains on verified decisions, evaluates held-out rows, exports a candidate and plays reversed pairs against two built-ins. Eight pairs are a smoke test. Use larger, independent samples to assess strength.

An **iteration** collects its scheduled games and commits the result. An optimizer update produces a new candidate. With evaluation enabled, `matches.json` records scores and `manifest.json` identifies the candidate and incumbent. When no whole decision fits the available training allowance, the trainer commits the collection and sampler state alone. It skips export, evaluation and learning rate decay, keeps both model pointers, and advances to the next task index. [Inspect the coverage and limits](#sampling-and-validation) before increasing the iteration count.

### Command-line options

Run `& $runner --help` to list the [native commands](#run-the-native-tools-directly). Each command accepts `--help`, including `& $runner train --help` and `& $runner replay --help`. The [command definitions](../src/ai/runner/cli.rs) supply the help text and defaults.

`--python` selects the interpreter for the learner and any prediction workers. It defaults to `python` on PATH. The trainer reads [the run JSON](#configure-a-run) and applies explicit experiment flags before saving `run.json`. Resume uses the saved settings and rejects conflicting overrides. Offline `--retrain` accepts encoder and target options. Its [utility settings](#game-utility) must match the recorded games. It rejects self-play overrides. The trainer and standalone runner both accept `--wait-us`, `--cache-mib`, `--batch-mib` and `--inference-timeout-ms` for neural inference. See [batching and timing](#run-the-native-tools-directly).

If you use [Goes](https://github.com/PratherConid/Goes/blob/d6cc22a938b42d8e6c9257def534f68a9b5e13b1/ai/src/train.cpp#L101-L169), pay particular attention to the two batch sizes and the unit used for the first collection.

| Setting | Goes trainer | Boards trainer |
| --- | --- | --- |
| Data before the first update | `--min-rows` counts training rows | [`--initial-games N`](#choose-the-self-play-teacher) or `search.initialGames` counts complete games |
| Games per subsequent iteration | `--games-per-iteration` | `--games-per-iteration` or `search.games` |
| Previous Go boards | `--past-occu N` | [`--past-occu N`](#go-occupancy-history) or `encoderOptions.pastOccu` |
| Previous Go actions | — | [`--past-action N`](#go-action-history) or `encoderOptions.pastAction` |
| Order resigned Go seats | — | [`--punish-early-resign`](#game-utility) or `utility.punishEarlyResign` |
| Go vertex bound | `--n-bound N` | [`--n-bound N`](#go-vertex-bound) or `encoderOptions.nBound` |
| Full search budget | `--full-visits` | `--full-visits` or `search.visits` |
| Concurrent games | `--gamegen-batch-size` | Up to `--workers` × `--games-per-worker` |
| Maximum inference batch | `--nn-max-batch` | `--batch-size` |
| Optimizer batch | `--batch-size` | `training.batch` |

Set `--cheap-visits` and `--cheap-probability` for `search.cheapVisits` and `search.cheapProbability`. The native runner calls its full budget `--visits`. See [self-play exploration](#self-play-exploration) for root and move controls and [how training examples are formed](#how-training-examples-are-formed) for `--policy-target` and `--value-targets`.

### Choose a network

| Task | Starting point | What to check |
| --- | --- | --- |
| Go on arbitrary graphs | [Graph model](go-run.json) | Uses exact adjacency. Supports disconnected, high-dimensional and irregular boards without a fixed grid. |
| Go on a useful 2D or 3D embedding | [CNN](go-cnn-run.json) | Choose a grid and scale covering every supported program. Increasing resolution also increases memory and computation. |
| Othello | [Pointwise model](othello-run.json) | Uses relative disc and board features and a value for the acting player. A terminal starting board contributes no decisions. |

Othello can also use the graph or CNN architectures. Keep the Othello encoder and recipes, choose the corresponding `network` settings, and supply a `grid` covering your boards for a CNN. Othello has no ownership labels, so keep `training.ownership` at zero.

The two Go starters use alternating seats, one color each, optional pass, area scoring, situational superko, no suicide and komi `[0, 7.5]`. The same encoder also supports multiplayer Go, multiple color choices and finite budgets. For more than two seats set `evaluation` to `null`. Automatic comparisons require two seats. The other seven games support search and replay with their built-in evaluators.

### Go vertex bound

Choose one positive `nBound` large enough for every board covered by the matcher. As in Goes, the [Go encoder](../Architecture.md#go-observations-and-history) uses its bit length for the number of liberty channels and divides group sizes by the bound. The run and each exported model store the resolved value. Smaller boards use the same channels and scale. Boards checks each actual draw against the bound.

- A CNN defaults to the product of its grid side lengths. A 9×9 grid gives `nBound = 81` and seven liberty channels.
- A fixed graph defaults to its vertex count. For a graph model with multiple sizes or per-game board sampling, set a shared bound explicitly. The [graph starter](go-run.json) uses 81 for both random rectangles and fixed 9×9. To include 19×19, set `--n-bound 361` and add `rectB(19, 19);` to `gameConfigMatcher.cleg`. Add a corresponding source to train on it.

Each game checks the selected model when preparing its inputs. An oversized board stops that task and reports the task index, run seed and Cleg seed. Training never resamples a board to make it fit. Changing the bound changes group-size inputs even when the channel count stays the same. Start a new run for a new bound. You can [replay raw games](#continue-initialize-or-reuse-data) with the new encoder.

### Go occupancy history

Go graph networks and CNNs use the current board by default. Add `--past-occu N` with a positive integer to include the last N completed plies. The equivalent top-level run setting is `"encoderOptions": {"pastOccu": 8}` for eight past boards. Omit the option to disable occupancy history.

```powershell
& $runner train --python $python --config training/go-run.json --run .\checkpoints\go\history --past-occu 8
```

The encoder reads newest first, counts passes and repeats the actual starting board when a game is shorter than N plies. A saved variation includes the path leading up to its starting node. Choosing a site before choosing a stone color leaves occupancy history unchanged. Each past board adds one channel per color plus empty. With ordinary two-color Go and `nBound = 81`, the vertex width is 13 by default and 37 with `--past-occu 8`. Games that offer multiple colors on a turn add one channel for the selected site. [Channel order and superko](../Architecture.md#go-observations-and-history)

### Go action history

Use `--past-action N` or `encoderOptions.pastAction` to give either Go network the last N [serialized actions](../Architecture.md#serialized-actions), newest first. N must be positive. Omit the option to disable it. You can combine both histories, for example `"encoderOptions": {"nBound": 81, "pastOccu": 2, "pastAction": 8}`.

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

Each slot adds one channel per vertex and a global bit for each color plus Finish. With ordinary two-color Go and `nBound = 81`, `--past-action 8` increases the vertex width from 13 to 21 and the global width from 5 to 29. At a turn boundary, `--past-action 1` can show only Finish or an empty history.

On 9×9, four ordinary placements fill eight action slots (672 additional floats). Four occupancy blocks use 972 additional floats and show the full board before each move. These counts measure stored features. The [graph network](networks.py) broadcasts global inputs to each vertex, so a smaller observation need not make inference faster.

The run and exported model store both history depths. Resume and warm start require them to match. To use different depths, create a new run and optionally [retrain from raw games](#continue-initialize-or-reuse-data). Boards reconstructs both inputs from saved events, including the path to a variation. Two compatible models can play each other with different depths.

## Convolutional Go

Use the [CNN starter](go-cnn-run.json) for 2D and 3D boards whose embedding is useful for play. It shares the [graph starter](go-run.json)'s Go observation, training sources and action format. The standard 9×9 preset and rectangles drawn from [go.json](go.json) both fit in a 9×9 box at unit scale. See [network architecture](../Architecture.md#neural-networks).

The starter leaves `network.layers` unset so the number of residual blocks follows the longest grid side, as in [Goes 2D](https://github.com/PratherConid/Goes/blob/d6cc22a938b42d8e6c9257def534f68a9b5e13b1/ai/src/model/cnn2d.cpp#L6-L80) and [3D](https://github.com/PratherConid/Goes/blob/d6cc22a938b42d8e6c9257def534f68a9b5e13b1/ai/src/model/cnn3d.cpp#L6-L72). On 9×9 this gives nine blocks of width 32. With the default kernels, the spatial path reaches the opposite corner after four blocks. [Global pooling](#global-pooling-blocks) lets information from the entire board reach every vertex as early as block 2.

```powershell
$cnn = ".\checkpoints\go\cnn"
& $runner train --python $python --config training/go-cnn-run.json --run $cnn
```

The `residual-cnn-v2` input layer combines a fixed 3×3 spatial convolution (3×3×3 in 3D) with a separate linear projection of global features.

Open **Games → Import AI resources → Import browser networks** and select `i-000001/candidate.onnx` from that run. Start a new game of standard Go on 9×9. Under **Players**, assign an AI seat and select **Neural network**. Deployment is identical for graph and convolutional models. The full [play instructions](../Readme.md#using-a-neural-model) also cover the server and terminal.

### Global pooling blocks

The 9×9 starter pools at blocks **2, 5 and 8**. Each of these blocks uses 8 channels to summarize the board and 24 to process local patterns. The two optional settings inside `network` work for both 2D and 3D CNNs.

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

The resolved counts are stored in `run.json`, PyTorch checkpoints and ONNX metadata. Changing the pooling layout changes the weights. Start a new run or [retrain from recorded games](#continue-initialize-or-reuse-data).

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

Each CNN checks the actual coordinates when preparing the game. A collision or out-of-bounds vertex fails the task. Two models in a match can have different grids. `metrics.json` records occupied fractions and geometry bytes per row, per optimizer batch of single-prefix decisions and per serving batch. Extra prefixes increase optimizer memory. These estimates exclude model activations and framework overhead.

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
$cfg.gameConfigMatcher.cleg = @($game.board.source)
$cfg.grid = @{ sideLens = @(5, 7, 3); embedScale = 2; connPx = 2 }
$path = Join-Path $PWD 'checkpoints/cube.json'
[IO.File]::WriteAllText($path, ($cfg | ConvertTo-Json -Depth 20), [Text.UTF8Encoding]::new($false))
& $runner train --python $python --config $path --run checkpoints/cube
```

To compare architectures on identical data, use `--retrain` with a dataset snapshot from the other architecture and compatible game settings. Replay computes the new model's geometry from saved positions. The checkpoint includes the full grid descriptor.

## Run files and recovery

Run artifacts stay under the repository root in ignored directories. Each run has its own ID even when the recipe and seed are identical. The current formats are `boards-run-v9`, `boards-dataset-v7` and `boards-selfplay-v8`. Each event has a `rule` shared with Boards game records. Only moves carry a `trace` with the rule ply, ordered action path through Finish and decision details. Start a new run with this format. Older self-play records cannot be mixed into it. The [model format](../Architecture.md#the-inference-contract) is `boards-model-v3`. The directory names below follow the first example.

| Under `checkpoints/go/trial/` | Purpose |
| --- | --- |
| `run.json` | Expanded settings, source and model catalog, seeds, run ID, pinned opponents, optimizer settings, dependency and stream versions, and any warm-start or offline inputs. |
| `initial.pt` | Learner's starting weights and input specification. The `initialWeights` digest in `run.json` identifies the exact file. Only a warm start uses this file for self-play. |
| `recipes.json` | Scheduled training sources. The saved model specification in `run.json` records the resolved matcher. |
| `evaluation.json` | When evaluation is enabled, the source quotas for a complete paired comparison. |
| `data/games/`, `data/features/` | Raw JSONL trajectories and [finalized training records](../src/ai/runner/game_record.rs) in MessagePack. Each file is addressed by its content digest. |
| `data/splits/` | Immutable additions to the [split history](../src/ai/runner/training/data/splits.rs). Each file identifies its parent by digest. |
| `i-000001/collection.json`, `i-000001/dataset.json` | Teacher identity, age and task range, active games, all fresh digests, split history reference and coverage by source and family. |
| `i-000001/state.json` | Rust sampling state, deferred decision, row credit, counters and next learning rate. |
| `i-000001/state.pt` | Live weights, AdamW state, optional averaged weights and PyTorch random states. |
| `i-000001/metrics.json` | Collection, training and validation diagnostics. |
| `i-000001/candidate.pt`, `i-000001/candidate.onnx` | After an update, PyTorch weights for self-play and the portable inference graph. Their file digests differ. |
| `i-000001/manifest.json`, `i-000001/matches.json` | Commit and parent digests, artifact hashes and model pointers. Only trained iterations write the comparison summary. |
| `latest.json` | Number and manifest digest of the last committed iteration. Either model pointer can refer to an older iteration. |

The [initializer](../src/ai/runner/training/run.rs) checks the network and evaluation opponents in a staging directory before publishing a new run. The [run store](../src/ai/runner/training/store.rs) commits the iteration manifest before atomically replacing the pointer. Successful commits retire collection scratch files. Keep the raw games for retained snapshots. Missing feature files are regenerated on demand from verified records, and a digest mismatch stops training. A raw record can outlive its encoder, and offline retraining rebuilds the features for the new learner. Only [published ONNX files](#publish-a-promoted-export) belong under `models/`.

The [replay buffer](../src/ai/runner/training/data/window.rs) keeps the verified record in memory and gathers rows directly from it. Each game shares board inputs and ownership. Each decision shares its value targets across selections. The [cache](../src/ai/runner/training/data/features.rs) uses up to `training.cacheMiB` MiB for resident record data (default 256). Reducing this setting can increase disk reads without changing the sampling window. Active batches can keep evicted games alive, and reconstruction, serialization and PyTorch require additional memory.

The trainer holds an OS lock on `.writer.lock` while advancing a run. The lock releases on process exit. Leave the file in place. `--resume` verifies the latest commit and checks older artifacts as needed. To check every committed manifest, initial weights, raw game, derived cache, match log and split assignment, run `& $runner archive $run`. [Archive verification](../src/ai/runner/training/archive.rs) reads files without replaying games or loading models. Recover missing raw games from a backup. Derived files can be rebuilt from the raw games.

## Continue, initialize or reuse data

```powershell
# Stop after three total committed iterations, including any already completed.
& $runner train --python $python --run $run --resume --iterations 3 --workers 2 --games-per-worker 3

# Initialize compatible weights and start a fresh optimizer and data window.
& $runner train --python $python --config training/go-run.json --run checkpoints/go/warm --warm-start "$run\i-000001\candidate.pt"

# Train a new learner from existing trajectories, without scheduling self-play.
& $runner train --python $python --config training/go-run.json --run checkpoints/go/offline --retrain "$run\i-000001\dataset.json"
```

- **Resume** checks the pinned run configuration, program and runner digests, library versions, device, opponent identities and latest iteration checksums. Pass the original `--config` to compare it field by field. Omitting it uses the frozen settings. Worker count, concurrent games, inference limits and the target iteration can change. Resume restores the live and averaged weights, optimizer, scheduler, sampler, random states and counters.
- **Recovery** starts from the last committed iteration. For the next iteration, it rechecks complete lines from interrupted attempts against the teacher, plan, indexed recipe and replay. A truncated final line is ignored. Only missing indices are scheduled. Invalid complete games stop the iteration and leave the offending shard and a diagnostic in `rejected.json`. The `collection` report in `metrics.json` associates runtime statistics with the exact task indices they cover. Recovered games with missing statistics still count toward `verifiedGames` and appear in `gamesMissingTelemetry`.
- **Warm start** imports a `candidate.pt` with matching game, rule revision, encoder, encoder options, input and output layouts, network and grid. It starts a fresh optimizer and window. Keep the file next to its original run data. With the same `splitBy`, the new run inherits all prior group assignments, including those evicted from the window. A detached checkpoint or different split strategy can leave prior exposure unknown. Check `splitHistory.knownAncestry` before interpreting validation results.
- **Retrain** accepts raw JSONL, dataset snapshots or both. A snapshot supplies its active window and references `data/games/` in its run. The [importer](../src/ai/runner/training/collection/retrain.rs) takes a union by `(run, split, index)`, counts identical records once and rejects different contents for one task. It re-encodes the games for the learner. See `collection.imports` in `metrics.json` for unique and duplicate counts per input file. When verified replay fails, `rejected.json` identifies the input that supplied the invalid game. Snapshot partitions and inherited assignments must agree. Only new groups receive a new split. Retraining fits once on the full union without self-play. Empty, incompatible or damaged data and an allowance too small for an update fail explicitly. Set `evaluation` to `null` to skip comparisons too.

## Configure a run

Start from [go-run.json](go-run.json), [go-cnn-run.json](go-cnn-run.json) or [othello-run.json](othello-run.json). Paths to recipes are relative to the settings file. The expanded settings and model specification are saved in `run.json`. Each source can contain a fixed Boards configuration, a saved game with a selected head or a board generator recipe. A program, the board produced by running it and a model's supported programs have different roles.

| Field | Effect |
| --- | --- |
| `seed` | Unsigned 64-bit seed. Task index, split and stream name determine each random stream independently of scheduling. |
| `modelSeed` | Unsigned 64-bit seed for initializing weights. Defaults to `seed`. Vary it to compare initializations on the same scheduled tasks. |
| `sources` | Each entry has a `recipe` object or filename and optional `weight` (positive integer), `family` and `lineage` fields. Weights define a repeating schedule. Weights 2 and 1 give the first source two games and the second one game per cycle. |
| `gameConfigMatcher` | Required [game-specific predicates](#game-configuration-matchers) for accepting a setup. |
| `encoder` | Registered Rust encoder. Go graph networks and CNNs use `go-graph-v5`, which encodes observations in vertex order. Othello uses `othello-v1`. The encoder supplies `layout.inputs` and `layout.outputs`. All sources must agree on the channels and their order. |
| `encoderOptions` | Go accepts [`nBound`](#go-vertex-bound), [`pastOccu`](#go-occupancy-history), [`pastAction`](#go-action-history) and [placement budget inputs](#go-placement-budget-inputs). Othello takes no options. |
| `network` | `residual-graph-v1` takes `width` and `layers`. `residual-cnn-v2` defaults to `width` 64 and `layers` equal to the longest side. Its `kernelSize` applies only to residual blocks and defaults to 3 (odd and at least 3). See [global pooling blocks](#global-pooling-blocks) for the CNN's pooling settings. `pointwise-v1` takes `width` and requires a single value and a single extra action. Graph and CNN models can keep `auxiliary: true` when `training.ownership` is zero. This preserves the ownership head for transfer and leaves its weights unchanged during fitting. By default the head exists only for positive ownership loss. |
| `grid` | Required for CNNs only. See [Size a grid](#size-a-grid) for `sideLens`, `embedScale` and `connPx`. |
| `utility` | Optional [game-specific settings](#game-utility) for evaluating outcomes. Go and Quantum Go accept `punishEarlyResign`. Other games accept an empty object. |
| `search` | Set `games` per iteration, full `visits`, optional `cheapProbability`, `cheapVisits`, random `opening` length and `maxEvents` safety limit. Choose [`initialGames` and `teacherPolicy`](#choose-the-self-play-teacher) for self-play. See [exploration settings](#self-play-exploration). |
| `training` | `steps` and `batch` count optimizer steps and sampled decisions per step. `windowGames` bounds the training games in the replay window. `samplesPerFresh` limits optimizer rows per new training row in that window. Choose [policy and value targets](#how-training-examples-are-formed). |
| `evaluation` | Set `pairs`, `visits`, optional `ms` for a second comparison, `opening`, a map of `opponents` to thresholds and the `incumbent` threshold. Set the entire section to `null` for training without automatic promotion, including multiplayer Go. |

### Game configuration matchers

Every training JSON must declare `gameConfigMatcher`. The [Go](go-run.json) and [Othello](othello-run.json) starters are complete examples. All fields must match together. Each declared source must pass before training begins. Adding a program or value to the matcher alone schedules no games. Retraining also checks each imported game against the new learner.

| Predicate | Example | Meaning |
| --- | --- | --- |
| Any | `{"kind":"any"}` | Every valid value for this field, including `null` where the game permits it |
| One of | `{"kind":"oneOf","values":[7.5]}` | Exactly one of the listed values. Use a nonempty list. |
| Range | `{"kind":"range","min":5.5,"max":8.5}` | Numeric fields only, inclusive, with at least one endpoint. Excludes `null`. |

**Othello** has a predicate for each dimension. For example, this accepts widths 6 and 8 with any valid height up to 10. It includes 6×10 even if that size never occurs in training.

```json
{
  "gameConfigMatcher": {
    "width": { "kind": "oneOf", "values": [6, 8] },
    "height": { "kind": "range", "max": 10 }
  }
}
```

**Go** uses a list of programs and field predicates. Missing game settings take their usual defaults before matching. Supply every matcher field shown in [go-run.json](go-run.json), including the ones set to `any`.

- `cleg` lists source strings. The [parser](../src/core/cleg/syntax/print.rs) normalizes spelling without running a program or drawing a seed. For boards without a program, the optional `graphs` list accepts exact adjacency lists in vertex order with each neighbor list sorted. Supply at least one program or graph.
- `turns` has one predicate per turn in order. A listed turn includes `player`, `stones` and optional `friendly` and `protected` sets. Seat IDs start at 0 and stone IDs at 1. `stoneOwners` has one predicate per color on its set of scoring seats. `stones` matches the whole display palette. `setup` matches initial occupancy in vertex order. Use `{"kind":"oneOf","values":[[]]}` for an empty board of any size.
- `komi` has one numeric predicate per seat. `koRule`, `scoreRule`, `allowSuicide` and `forcedPassOnly` accept `any` or `oneOf`. Broadening the accepted komi or rules does not add inputs telling the network which value is in use.
- `playerLimits[color][seat]`, `globalLimits[color]` and `maxPlies` each accept a separate predicate. Array indices start at 0. `{"kind":"oneOf","values":[null,0,10]}` accepts unlimited, zero or ten. Use `[null]` in the list for unlimited alone, `{"kind":"range","min":0}` for every finite limit, or `{"kind":"any"}` for both.
- Array lengths fix seat, color and turn counts across the model. When any accepted turn can offer several colors, the encoder saves `includeSelection: true` so that all sources use the same pending-site channel.

### Go placement budget inputs

Set `encoderOptions.playerStoneBudget` and `encoderOptions.globalStoneBudget` independently of matching. Omit either array to omit that entire group of inputs. Within an array, `null` omits a block. A width from 0 through 53 adds one bit for a finite limit and that many [remaining-count channels](../Architecture.md#go-observations-and-history). Width 0 retains just the bit. Unlimited play gives all zeros. A finite limit with zero remaining gives all ones.

For example, this two-color, two-seat encoder tracks the first seat’s allowance for the first color, and whether there is a global limit for the second color. It uses five extra global channels.

```json
{
  "encoderOptions": {
    "nBound": 81,
    "playerStoneBudget": [[3, null], [null, null]],
    "globalStoneBudget": [null, 0]
  }
}
```

### Game utility

Go and Quantum Go rank each seat against every opponent. Beating one opponent contributes +1, tying contributes 0 and losing contributes −1. Average these comparisons to get the seat’s utility. For three distinct scores, first, second and third get +1, 0 and −1. If the top two scores tie, the utilities are +0.5, +0.5 and −1. Game winners still come from the rules.

An active player always ranks above a player who resigned or timed out. By default resigned players tie with one another. Set `"utility": { "punishEarlyResign": true }` at the top level of a training JSON or pass `--punish-early-resign` to `train`, `selfplay` or `match` to rank earlier resignations lower. Use `--punish-early-resign=false` to override a true JSON setting. This affects games with multiple resignations, including saved branches. Self-play does not automatically resign. Paired matches currently have only two seats.

The runner saves resolved settings in the run, game records and training provenance. Replay uses the recorded settings. Resume and retraining require the same objective. Settings are independent of the evaluator and [model matcher](#game-configuration-matchers).

### Choose the self-play teacher

The teacher is the evaluator used inside MCTS. A fresh run starts with **uniform MCTS** entirely in Rust. At each decision the evaluator assigns equal priors to legal next actions and starts with zero scalar values or equal probabilities for each possible pair result. The game applies known resignations before search backs up the estimate. Search still uses terminal results, exploration noise and visit counts. For example, a Go site choice and a subsequent color choice each get their own uniform prior. The seeded `initial.pt` initializes the learner. A `--warm-start` run uses the supplied weights for both the initial teacher and the learner.

Set `search.initialGames` to a positive integer, or override it with `--initial-games N`. The default is `search.games`. The trainer collects exactly N games in iteration one before training. Each subsequent iteration collects `search.games` games. With the Go starter, this command collects 50 games, trains once, then uses the new network for 32 games and trains again.

```powershell
& $runner train --python $python --config training/go-run.json --run checkpoints/go/first50 --initial-games 50 --iterations 2
```

The first collection uses game indices 0–49 and the second uses 50–81. The source schedule and seed streams continue across this boundary. The count includes games held out for validation and games without targets. The [replay window](#sampling-and-validation) still limits the data used for training. If an iteration cannot update the learner, the current teacher stays in use.

The effective count is saved in `run.json`. `collection.json` identifies the generating weights by digest when applicable. `teacherIteration` is zero for the initial teacher. `teacherAge` counts completed iterations since the current teacher was produced in this run. Resume with `--run <directory> --resume` to reuse it. If you repeat `--config` for verification, repeat any command-line override too. Offline `--retrain` runs skip self-play.

`search.teacherPolicy` controls which evaluator plays subsequent games.

| Policy | Teacher after a collection |
| --- | --- |
| `latest` (default) | Use the latest committed candidate regardless of evaluation results. |
| `fixed` | Keep the initial teacher throughout training, either uniform or the warm-start network. |
| `promoted` | Keep the initial teacher until a candidate passes evaluation, then use the latest promoted network. Requires evaluation. |

The optimizer always resumes from the most recently committed training state. Changing the teacher policy requires a new run. Each collection pins its evaluator and, for a network, its weight digest. Each game records the resolved player, seat map and search parameters. Built-in heuristics can be evaluation opponents. The trainer rejects `search.teacher`.

### Self-play exploration

The [runner](../src/ai/runner/decision.rs) starts every self-play search with zero visits. It keeps cached network predictions. A cheap search uses the original priors and ordinary first-play urgency. A full search sets the root urgency reduction to zero, applies the early-to-late policy temperature, mixes in one [Dirichlet draw](../src/ai/selfplay/noise.rs) over legal actions and can force additional visits. Other nodes use the evaluator’s normal policy. Interactive play and paired matches keep their own move selection and subtree reuse.

The trainer and native `selfplay` accept the same flags below. The last column gives [shared defaults](../src/ai/selfplay/defaults.json). An omitted field in `search.exploration` takes its default.

| CLI flag | Field under `search.exploration` | Meaning and default |
| --- | --- | --- |
| `--root-noise-weight` | `rootNoiseWeight` | Fraction of the full root prior replaced by noise, 0.25. Set to 0 to disable noise. |
| `--root-noise-concentration` | `rootNoiseConcentration` | Positive total concentration over all legal actions, 10.83. |
| `--forced-playouts` | `forcedPlayouts` | Nonnegative coefficient for revisiting explored actions, 2. Set to 0 to disable forcing. |
| `--root-temperature-early`, `--root-temperature` | `rootTemperatureEarly`, `rootTemperature` | Positive temperatures for full-search priors before noise, 1.25 and 1.1. |
| `--move-temperature-early`, `--move-temperature` | `moveTemperatureEarly`, `moveTemperature` | Nonnegative temperatures for choosing a complete move on both budgets, 0.75 and 0.15. Zero chooses a maximum, breaking ties randomly. |

Both temperatures follow `late + (early − late) × 2^(−ply / √N)` for the actual vertex count N. A 9×9 board has a nine-ply half-life. The noise concentration is split equally between a uniform allocation and positive deviations above the mean of clipped log priors. Equal priors give a uniform allocation.

PUCT chooses each first visit. A visited root action with prior P and count below `√(forcedPlayouts × P × rootVisits)` takes priority. This follows [KataGo’s rule for existing children](https://github.com/lightvector/KataGo/blob/d91ea855110dae533f0aada947b2b7d78cc8a4e1/cpp/search/searchexplorehelpers.cpp#L153-L226). Forcing every unvisited action on a wide board could consume the entire budget.

### How training examples are formed

Each search records its mean `outcomes` in game order. The completed game’s `values` hold the terminal utilities in seat order. Each full search also produces one policy row per genuine choice on the played path, with unit weight divided among the rows. Forced actions have no row. A cheap search contributes to earlier value targets without producing rows of its own. Recorded openings, random openings, automatic moves, recovery and chance events have no search values. See the [record format](../Architecture.md#self-play-records-and-replay).

**Policy.** [Rust](../src/ai/selfplay/policy.rs) keeps the most stably explored root action and reduces other counts to what PUCT would still request given the final means. [Move sampling](../src/ai/selfplay/sampling.rs) uses these reduced counts. It preserves the conditional distribution of completions within each first action, combines equivalent complete moves, applies the move temperature and then chooses a corresponding ordered path. The confidence adjustment only affects training.

| `--policy-target` or `training.policyTarget` | Supervision for the first action |
| --- | --- |
| `raw` | Recorded visit counts. |
| `pruned` | Counts after the PUCT reduction. |
| `lcb` (default) | Reduced counts with a possible increase for the best supported lower confidence bound. |

All three use raw visits for later choices. The legal mask includes unvisited and pruned actions. Replay derives the weights from saved root statistics, so `--retrain` can use any of the three policies with the same archive.

**Value.** For P ≥ 2 seats, both Go networks predict one distribution per unordered pair, in order `(0,1), (0,2), …, (P−2,P−1)`. The three classes mean the first seat finishes ahead, tied or behind. The final label Z has probability one on the actual class. Search uses P(ahead) − P(behind) in each comparison. A solo Go game retains a scalar because it has no opponents. Othello uses its usual +1 for a win, 0 for a draw and −1 for a loss.

For each horizon, [Rust](../src/ai/runner/game_record.rs) starts with Z and works backward over searched decisions. At decision t, `Y[t] = f × search[t] + (1 − f) × Y[t+1]` with `f = 1 / (1 + c × N)`. The short, medium and long coefficients are 0.016, 0.056 and 0.176. All prefixes of one decision get the same label. Go keeps each probability separately through the recurrence. Othello takes the acting seat’s scalar after the recurrence.

| `--value-targets` or `training.valueTargets` | [Value loss](batches.py) |
| --- | --- |
| `separate` (both Go starters) | Predict Z and the three horizons separately. Average the four losses. Only the final head supplies search values. |
| `blend` | Train one prediction against the equal mean of Z and all three horizons, following [Goes](https://github.com/PratherConid/Goes/blob/d6cc22a938b42d8e6c9257def534f68a9b5e13b1/ai/src/training/self_play.cpp#L123-L149). |
| `terminal` (default when omitted) | Predict Z alone. |

Categorical value heads use cross-entropy averaged over pairs. Scalar heads use mean squared error. The total loss adds masked policy cross-entropy and the selected value loss. Go also supports ownership cross-entropy averaged over real vertices. For C colors, `2C + 1` classes distinguish neutral sites, stones by color and empty territory by color. Missing labels are ignored. The Go starters use ownership weight 0.2. [Inference and ONNX export](networks.py) return only site logits, extra action logits and the primary outcome prediction. The temporal projections and ownership head remain in PyTorch training checkpoints.

### Sampling and validation

`training.splitBy` defaults to `game`. The `validation` fraction defaults to 0.15. All decisions and prefixes from one lineage stay together. Boards JSON saves and `replay --extract` carry `lineage` across copies, head changes and revisions. For an external tree without this field, set the same source `lineage` on each revision. Otherwise the whole tree digest groups its heads, and an edited tree has a different digest. For generated games the lineage uses recipe, seed, split and task index.

Choose `topology` to hold out boards. Transposed ordinary rectangles share a group. Other graphs use ordered adjacency. With a single topology there may be no validation set. A small number of groups can hold out an entire source. `validation: 0` disables new holdouts while preserving existing assignments. The trainer reports missing and held-out sources before fitting and omits validation metrics when there are no validation rows.

The [window](../src/ai/runner/training/data/window.rs) keeps up to `windowGames` training games and up to `max(1, round(windowGames × validation))` validation games separately. The [split ledger](../src/ai/runner/training/data/splits.rs) retains earlier assignments after eviction. `dataset.json` reports fresh and retained counts by family, the original run and source indices, split coverage, distinct seeds, starts, trajectories, topologies, raw and feature bytes, endings and search statistics by prefix. Inspect `sharedTreeStarts` for saved paths that appeared on both sides of a split with conflicting lineage IDs.

A `family` is a stable sampling ID. Supply an explicit name such as `rectangles` to reference it in `training.familyWeights`. Defaults use `recipe:<digest>` or `tree:<lineage>`. Those prefixes are reserved. Give unrelated recipes distinct IDs, even across imported runs. Separate names can distinguish uses of the same recipe. For a 3-to-1 ratio in the Go starter use `"familyWeights": {"rectangles": 3, "9x9": 1}`. Weights default to one and normalize over the families with retained training rows. Each family’s actual selection probability is in `coverage.families`.

The [sampler](../src/ai/runner/training/sampling.rs) first chooses a family using the [same index](../src/ai/runner/training/data/coverage.rs) as the coverage report. Generation quotas only affect which games are available. With `sampleBy: "game"` (default), it chooses a game uniformly, then a decision uniformly within that game. With `"decision"` every retained decision in the family has the same chance. Sampling uses replacement. Rust uses SplitMix64 for the sampling stream and saves its position at each commit. Grid orientations use a separate stream keyed by seed and optimizer step. A complete decision contributes all its trained prefixes.

`training.batch` counts decisions. `samplesPerFresh` grants row credit for each new training row retained in the window. The [Rust training loop](../src/ai/runner/training/fit.rs) stops at `steps` or when the next whole decision would exceed that credit. A partial batch can still produce an update. The [sampler state](../src/ai/runner/training/sampling.rs) preserves the exact deferred decision and blocked credit across resume and window eviction. Reaching the step limit carries only fractional credit.

`surprise` weights rows by one plus the policy KL divergence from the frozen starting candidate. `ownership` sets the auxiliary loss coefficient. `learningRate`, `decay` and `averageDecay` control the initial AdamW learning rate, decay per successful fit and averaging per update. [Training metrics](metrics.py) and the [Rust reports](../src/ai/runner/training/metrics.rs) include loss weighted over all sampled rows, the mean of step losses, head sums and effective weight, batch sizes, family draws and weights, gradients, clipping and the binding limit. The first update also records value calibration and legal policy entropy by board size on each game’s first trainable prefix. Calibration reports squared error per number and counts a pair as saturated if one class exceeds 95% probability. Validation uses original decision weights. `metrics.json` reports errors overall and by family, size, prefix length and game phase. `phase.early`, `phase.middle` and `phase.late` group the first, middle and last thirds of the searched continuation, including cheap turns when locating each decision. `value` is the primary prediction’s cross-entropy or scalar mean squared error against the final outcome. `valueShort`, `valueMedium` and `valueLong` measure predictions against their own targets. The `Final` suffix measures the same predictions against the actual outcome. Training’s `headSums.valueLoss` tracks the value term used in the objective.

In `dataset.json`, `summary.prefixes["0"]` describes fresh root rows. `visitCoverage` and `targetCoverage` divide visited and retained action counts by the number of legal actions across those rows. `prunedFraction` measures the fraction of raw visits removed before confidence adjustment. `lcbAddedWeight` reports the extra weight separately. The same counters are available by family and split under `coverage.families`.

### Paired evaluation

By default, evaluation divides the pairs evenly across the sources, assigning any remainder in source order. Training weights do not affect this schedule. Set `evaluation.pairsBySource` to an explicit array such as `[4, 2, 2]` for eight pairs over three sources. Every source needs at least one pair. Set `evaluation.reuseOpenings` to false to advance the match seed each iteration. It defaults to true.

Each pair reverses seats on the same setup and opening. A game with no player decisions is automatic. An automatic game excludes the whole pair, as does a pair in which one player never chose a move. Direct samples and searches both count. `scheduledPairs`, `pairs`, `excludedPairs`, `automaticGames` and the two players’ `decisions` distinguish scheduled games from evidence. An incomplete comparison is inconclusive and cannot promote. A changed opponent file fails verification even if its interface still matches.

[Promotion](../src/ai/runner/training/promotion.rs) scores eligible pairs using one point per win and half per draw. `confidencePenalty` multiplies the pooled standard error of pair means (`pairedSE`) and subtracts it from the score before checking each threshold. Every comparison must pass. [Results](../src/ai/runner/evaluate.rs) also show scores by source and seat. `fixedMixSE` estimates uncertainty conditional on the scheduled source mix when all pairs qualify and every source has at least two pairs. It is diagnostic. Reserve independent openings for final comparisons. Timing and numerical differences can affect search even at a fixed seed.

### Model metadata

ONNX stores the model specification under `boards`, including the resolved [`gameConfigMatcher`](#game-configuration-matchers). The [same Rust code](../Architecture.md#model-discovery-and-the-ui) checks the predicate for the dropdown and the selected network. Input widths, vertex bounds and CNN grid geometry belong to the encoder. The selected network checks the actual board when used.

Training exports include a separate `boards.training` field with families, recipe digests and cumulative sampled decisions in `drawsThisRun`. Warm-start weights can include earlier experience. Only `boards` affects matching. To read an exported file with the training environment, run

```powershell
& $python -B -c "import json,onnx,sys; m=onnx.load(sys.argv[1],load_external_data=False); print(json.dumps({p.key:json.loads(p.value) for p in m.metadata_props if p.key in ('boards','boards.training')},indent=2))" "$run\i-000001\candidate.onnx"
```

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
$cfg.gameConfigMatcher.cleg = @(foreach ($source in $cfg.sources) { $source.recipe.board.source })
$cfg.search.games = 90
$cfg.encoderOptions.nBound = 2 * 13 * 13
$cfg.training.splitBy = 'topology'
$path = Join-Path $PWD 'checkpoints/graphs.json'
[IO.File]::WriteAllText($path, ($cfg | ConvertTo-Json -Depth 12), [Text.UTF8Encoding]::new($false))
& $runner train --python $python --config $path --run checkpoints/graphs
```

This model accepts new seeds of those programs. To accept a fixed 9×9 rectangle as well, append `"rectB(9, 9);"` to `gameConfigMatcher.cleg`. A random rectangle that produces a 9×9 board has a different program identity.

## Run the native tools directly

```powershell
$lab = ".\checkpoints\manual"
New-Item -ItemType Directory -Force -Path $lab | Out-Null
& $runner describe --config training/go.json --encoder go-graph-v5 --n-bound 81 --past-occu 8
& $runner selfplay --config training/go.json --model uniform --n-bound 81 --past-occu 8 --games 8 --visits 48 --seed 431 --output "$lab\games.jsonl"
& $runner replay --input "$lab\games.jsonl"
& $runner replay --input "$lab\games.jsonl" --audit training/go.json
& $runner replay --input "$lab\games.jsonl" --extract 0 "$lab\review.json"
& $runner selfplay --config "$lab\review.json" --branch 3 --model uniform --games 4 --output "$lab\branches.jsonl"
& $runner selfplay --config training/go.json --python $python --model "$run\i-000001\candidate.pt" --games 12 --workers 2 --games-per-worker 3 --batch-size 6 --output "$lab\network.jsonl"
& $runner match --config training/go.json --python $python --model "$run\i-000001\candidate.onnx" --against score-atari --visits 64 --games 60 --opening 4 --output "$lab\match.jsonl"
& $runner evaluate "$lab\match.jsonl"
```

Standalone `selfplay` defaults to `--model uniform`. Use `--model default` to request the game's usual evaluator, or supply a registered ID or checkpoint path. Each invocation generates `--games` games with one evaluator. The Rust trainer coordinates the switch between iterations.

`describe`, `selfplay` and `replay` accept `--encoder-options JSON` or any combination of the Go flags `--past-occu N`, `--past-action N` and `--n-bound N`. An individual flag overrides just its field, so changing a history depth during replay keeps the recorded bound. These flags configure the learner. A teacher always uses its own saved inputs. With no encoder flags, standalone self-play inherits a neural teacher’s settings or uses the game's defaults for a built-in teacher. Paired matches have no learner.

`describe` prints the input and output layouts in `spec.layout` along with each declared source’s identity. Pass `--game-config-matcher <JSON>` to validate all sources and include the resolved predicate. Without this option the standalone command describes tensors only. A per-game Cleg program is parsed without being evaluated. Use a declared grid or vertex bound for that program. A fixed primary graph can provide its size if the bound is omitted. The runner resolves each player against the actual game when the task starts.

Runner outputs are created exclusively. Choose new names when repeating a command. Use `--run` and `--start-index` or sorted `--indices` to give independently recorded self-play tasks unique IDs. The default split names are `train` and `match`. For equal-time matches replace `--visits` with `--ms`. The runner gives each worker one timed game and still batches across workers. Match game counts and starting indices must be even. Use `--opening 0` to let players act from the start. `rawOutcomes` includes every terminal game. Run `boards-ai evaluate MATCHES.jsonl` to score eligible pairs.

- A fixed input is a full game configuration. A saved game uses the selected head, or a node specified by `--branch`. This restores the actual path, including chance, automatic moves and repetition history. Earlier moves receive no new targets. All current games can play with their [registered built-ins](../Readme.md#built-in-evaluators). Sampling algorithms are available in matches only. The `--sizes 6,8,6x8` shortcut is specific to Othello.
- [Generated inputs](go.json) use a Cleg board with `"sampling": "per-game"` or `"sampling": "fixed"` plus a 32-bit `seed`. For Quantum Go supply its ordinary configuration fields under `rules`, excluding the board and game ID. For Dots and Boxes use `"rules": {"selector": "(all quad)"}`. For graph Chess and Amazons use their graph settings and optionally `"randomized": true`. A separate stream controls opening or face generation. A failed setup reports the task and seed.
- **Replay** verifies masks, selected paths, visits, actors, chance outcomes, positions and terminal supervision. The saved board and events are sufficient. `--audit` also reruns the recipe. `--features` reconstructs vertex and global observations from the recorded encoder and options. Standalone replay supplies graph topology. `--past-occu N` and `--past-action N` override the respective depths for that replay. `--encoder ID` starts from that encoder's defaults. `--learner run.json` uses the specified run's exact contract, including its grid and geometry for a CNN. Use this flag on its own without encoder overrides. `--extract` writes a normal game JSON file for the Boards UI.
- **Batching** uses `--workers` native threads with `--games-per-worker` independent games each. A game awaits one evaluation at a time. `--batch-size` caps positions. The trainer’s defaults allow six concurrent games, so six is the largest possible batch even with a limit of 16. `--batch-mib` caps packed inputs (default 32 MiB), `--cache-mib` budgets prediction caching (64 MiB, zero disables) and `--wait-us` controls intentional waiting (zero by default). `--inference-timeout-ms` optionally terminates a stalled worker during model load or a single batch exchange. Idle time is excluded. The deadline is disabled by default. Keep total AI parallelism on this laptop [below 16](../Architecture.md#contract-checks), including library threads.
- **Metrics** report queue capacity, batch counts and size distribution, input bytes, vertices, directed graph edges or grid cells, cache hits, merges, forward time, visit counts and decision latency. `meanQueueUs` averages waiting time over evaluated and merged requests. Forward time covers the whole worker exchange. Waiting can overlap, so use `playingSeconds` for elapsed play and `seconds` for elapsed time including model load.

## Publish a promoted export

The files under `checkpoints/` and `models/` stay inside Boards and out of Git. Keep `state.pt` for resume, `candidate.pt` for native self-play, and `candidate.onnx` for interactive inference. The ONNX file contains its metadata and weights. It has no companion files.

```powershell
$latest = Get-Content "$run\latest.json" -Raw | ConvertFrom-Json
$dir = "i-{0:D6}" -f $latest.iteration
$manifest = Get-Content "$run\$dir\manifest.json" -Raw | ConvertFrom-Json
if ($manifest.incumbent) {
  $source = Join-Path $run ("i-{0:D6}\candidate.onnx" -f $manifest.incumbent.iteration)
  if ((Get-FileHash -LiteralPath $source -Algorithm SHA256).Hash -ne $manifest.incumbent.onnx) { throw "Unexpected model digest" }
  New-Item -ItemType Directory -Force -Path models | Out-Null
  Copy-Item -LiteralPath $source -Destination ("models/" + $manifest.incumbent.onnx + ".onnx")
}
```

You can use descriptive filenames and organize exports in any subfolders of `models/`. The server and terminal scan recursively at startup and read the game from each export. Restart the process after installing files. For browser inference, select the export in **Games → Import AI resources → Import browser networks**. Matching uses the game contract and content ID. The model file stays on the host running inference.
