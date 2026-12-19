# Self-play and training

Use [the play instructions](../Readme.md#using-a-neural-model) if you already have a Boards ONNX model. Python is needed for training and native neural self-play. Browser, terminal and server play use the exported model directly.

[Rust](../src/ai/runner/) owns game generation, rule history, search, legal actions, visit targets and replay. A [Python worker](serve.py) runs a single batched forward pass for all the positions in each request. Self-play loads PyTorch weights into the [same network](architectures.py) that the optimizer trains. Promotion matches load the ONNX export. See [the inference contract](../Architecture.md#the-inference-contract) and [open issues](../Issues.md#ai-search-and-training).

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
& $python -B training/train.py --config training/go-run.json --run $run
```

To train Othello, use `--config training/othello-run.json` and a different run directory. The [Othello starter](othello-run.json) evaluates candidates against Position and mobility on 6×6, 8×8 and 8×10. Start with CPU. Pass `--device cuda` with a CUDA-enabled PyTorch installation to use a GPU for training and PyTorch self-play. Export checks and automatic promotion matches use CPU ONNX Runtime. No download of a trained model is required. The tests check exported models against real replay data. With Node 24 and `npm ci` they also exercise the [WASM client](../src/ai/inference.ts).

The [small Go run](go-run.json) starts with 32 games of uniform MCTS across [random rectangles](go.json) and the default 9×9 board. It replays every event in Rust, trains on verified decisions, evaluates held-out rows, exports a candidate and plays reversed pairs against two built-ins. Eight pairs are a smoke test. Use larger, independent samples to assess strength.

An **iteration** collects its scheduled games and commits the result. An optimizer update produces a new candidate. With evaluation enabled, `matches.json` records scores and `manifest.json` identifies the candidate and incumbent. When no whole decision fits the available training allowance, the trainer commits the collection and sampler state alone. It skips export, evaluation and learning rate decay, keeps both model pointers, and advances to the next task index. [Inspect the coverage and limits](#sampling-and-validation) before increasing the iteration count.

### Command-line options

Run `python -B training/train.py --help` for the [trainer options](cli.py) or `& $runner --help` for the [standalone tools](#run-the-native-tools-directly). The trainer takes runtime options on the command line and reads the experiment settings from [the run JSON](#configure-a-run). The trainer and standalone runner both accept `--wait-us`, `--cache-mib`, `--batch-mib` and `--inference-timeout-ms` for neural inference. See [batching and timing](#run-the-native-tools-directly).

If you use [Goes](https://github.com/PratherConid/Goes/blob/d6cc22a938b42d8e6c9257def534f68a9b5e13b1/ai/src/train.cpp#L101-L169), pay particular attention to the two batch sizes and the unit used for the first collection.

| Setting | Goes trainer | Boards trainer |
| --- | --- | --- |
| Data before the first update | `--min-rows` counts training rows | [`--initial-games N`](#choose-the-self-play-teacher) or `search.initialGames` counts complete games |
| Games per subsequent iteration | `--games-per-iteration` | `search.games` |
| Full search budget | `--full-visits` | `search.visits` |
| Concurrent games | `--gamegen-batch-size` | Up to `--workers` × `--games-per-worker` |
| Maximum inference batch | `--nn-max-batch` | `--batch-size` |
| Optimizer batch | `--batch-size` | `training.batch` |

### Choose a network

| Task | Starting point | What to check |
| --- | --- | --- |
| Go on arbitrary graphs | [Graph model](go-run.json) | Uses exact adjacency. Supports disconnected, high-dimensional and irregular boards without a fixed grid. |
| Go on a useful 2D or 3D embedding | [CNN](go-cnn-run.json) | Choose a grid and scale covering every supported program. Increasing resolution also increases memory and computation. |
| Othello | [Pointwise model](othello-run.json) | Uses relative disc and board features and a value for the acting player. A terminal starting board contributes no decisions. |

Othello can also use the graph or CNN architectures. Keep the Othello encoder and recipes, choose the corresponding `network` settings, and supply a `grid` covering your boards for a CNN. Othello has no ownership labels, so keep `training.ownership` at zero.

The two Go starters use alternating seats, one color each, optional pass, area scoring, situational superko, no suicide and komi `[0, 7.5]`. The same encoder also supports multiplayer Go, multiple color choices and finite budgets. For more than two seats set `evaluation` to `null`. Automatic comparisons require two seats. The other seven games support search and replay with their built-in evaluators.

## Convolutional Go

Use the [CNN starter](go-cnn-run.json) for 2D and 3D boards whose embedding is useful for play. It shares the [graph starter](go-run.json)'s Go observation, training sources and action format. The standard 9×9 preset and rectangles drawn from [go.json](go.json) both fit in a 9×9 box at unit scale. The example uses four residual blocks of width 32. See [network architecture](../Architecture.md#neural-networks). The [Goes 2D](https://github.com/PratherConid/Goes/blob/d6cc22a938b42d8e6c9257def534f68a9b5e13b1/ai/src/model/cnn2d.cpp#L6-L80) and [3D](https://github.com/PratherConid/Goes/blob/d6cc22a938b42d8e6c9257def534f68a9b5e13b1/ai/src/model/cnn3d.cpp#L6-L72) implementations informed the design.

```powershell
$cnn = ".\checkpoints\go\cnn"
& $python -B training/train.py --config training/go-cnn-run.json --run $cnn
```

Open **Games → Import AI resources → Import browser networks** and select `i-000001/candidate.onnx` from that run. Start a new game of standard Go on 9×9. Under **Players**, assign an AI seat and select **Neural network**. Deployment is identical for graph and convolutional models. The full [play instructions](../Readme.md#using-a-neural-model) also cover the server and terminal.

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

For a mixture, take the largest required length **on each axis** over all programs and draws. All inputs to one CNN need the same dimension. The validity channel distinguishes a missing vertex from a legal empty intersection.

Before collection the trainer [checks the scheduled draws](../src/ai/runner/grid.rs) for each training and match grid, including file opponents. It uses the actual split, start index, seed and pair schedule. A collision or overflow stops the iteration with the failing task and seeds. Choose a new grid or encoding and start a new run. Retrying the same draws with the same grid repeats the failure. `metrics.json` records occupied fractions and geometry bytes per row, per optimizer batch of single-prefix decisions and per serving batch. Extra prefixes increase optimizer memory. These estimates exclude model activations and framework overhead.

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

Run artifacts stay under the repository root in ignored directories. Each run has its own ID even when the recipe and seed are identical. The current formats are `boards-run-v5`, `boards-dataset-v3` and `boards-selfplay-v4`. The ONNX model format remains `boards-model-v1`. The directory names below follow the first example.

| Under `checkpoints/go/trial/` | Purpose |
| --- | --- |
| `run.json` | Expanded settings, source and model catalog, seeds, run ID, pinned opponents, optimizer settings, dependency and stream versions, and any warm-start or offline inputs. |
| `initial.pt` | Learner's starting weights and input specification. The `initialWeights` digest in `run.json` identifies the exact file. Only a warm start uses this file for self-play. |
| `recipes.json`, `model-configs.json` | Scheduled training sources and the full set of supported sources including alternatives, respectively. |
| `evaluation.json` | When evaluation is enabled, the source quotas for a complete paired comparison. |
| `data/games/`, `data/features/` | Immutable raw records addressed by digest and derived feature files. Each game stores its topology once. |
| `data/splits/` | Immutable additions to the [split history](splits.py). Each file identifies its parent by digest. |
| `i-000001/collection.json`, `i-000001/dataset.json` | Teacher identity, age and task range, active games, all fresh digests, split history reference and coverage by source and family. |
| `i-000001/state.pt`, `i-000001/metrics.json` | Optimizer, schedule, sampler including any deferred decision, RNG states, live and averaged weights, counters and diagnostics. |
| `i-000001/candidate.pt`, `i-000001/candidate.onnx` | After an update, PyTorch weights for self-play and the portable inference graph. Their file digests differ. |
| `i-000001/manifest.json`, `i-000001/matches.json` | Commit and parent digests, artifact hashes and model pointers. Only trained iterations write the comparison summary. |
| `latest.json` | Number and manifest digest of the last committed iteration. Either model pointer can refer to an older iteration. |

The [initializer](run_state.py) checks the network and evaluation opponents in a staging directory before publishing a new run. The [run store](run_store.py) commits the iteration manifest before atomically replacing the pointer. Successful commits retire collection scratch files. Keep the raw games for retained snapshots. Missing feature files are regenerated on demand from verified records, and a digest mismatch stops training. A raw record can outlive its encoder, and offline retraining rebuilds the features for the new learner. Only [published ONNX files](#publish-a-promoted-export) belong under `models/`.

The trainer holds an OS lock on `.writer.lock` while advancing a run. The lock releases on process exit. Leave the file in place. `--resume` verifies the latest commit and checks older artifacts as needed. To check every committed manifest, initial weights, raw game, derived cache, match log and split assignment, run `& $python -B training/archive.py $run`. [Archive verification](archive.py) reads files without replaying games or loading models. Recover missing raw games from a backup. Derived files can be rebuilt from the raw games.

## Continue, initialize or reuse data

```powershell
# Stop after three total committed iterations, including any already completed.
& $python -B training/train.py --run $run --resume --iterations 3 --workers 2 --games-per-worker 3

# Initialize compatible weights and start a fresh optimizer and data window.
& $python -B training/train.py --config training/go-run.json --run checkpoints/go/warm --warm-start "$run\i-000001\candidate.pt"

# Train a new learner from existing trajectories, without scheduling self-play.
& $python -B training/train.py --config training/go-run.json --run checkpoints/go/offline --retrain "$run\i-000001\dataset.json"
```

- **Resume** checks the pinned run configuration, program and runner digests, library versions, device, opponent identities and latest iteration checksums. Pass the original `--config` to compare it field by field. Omitting it uses the frozen settings. Worker count, concurrent games, inference limits and the target iteration can change. Resume restores the live and averaged weights, optimizer, scheduler, sampler, random states and counters.
- **Recovery** starts from the last committed iteration. For the next iteration, it rechecks complete lines from interrupted attempts against the teacher, plan, indexed recipe and replay. A truncated final line is ignored. Only missing indices are scheduled. Invalid complete games stop the iteration and leave the offending shard and a diagnostic in `rejected.json`. The `collection` report in `metrics.json` associates runtime statistics with the exact task indices they cover. Recovered games with missing statistics still count toward `verifiedGames` and appear in `gamesMissingTelemetry`.
- **Warm start** imports a `candidate.pt` with matching game, rule revision, encoder, layout, network and grid. It starts a fresh optimizer and window. Keep the file next to its original run data. With the same `splitBy`, the new run inherits all prior group assignments, including those evicted from the window. A detached checkpoint or different split strategy can leave prior exposure unknown. Check `splitHistory.knownAncestry` before interpreting validation results.
- **Retrain** accepts raw JSONL, dataset snapshots or both. A snapshot supplies its active window and references `data/games/` in its run. The [importer](retrain.py) takes a union by `(run, split, index)`, counts identical records once and rejects different contents for one task. It re-encodes the games for the learner. See `collection.imports` in `metrics.json` for unique and duplicate counts per input file. When verified replay fails, `rejected.json` identifies the input that supplied the invalid game. Snapshot partitions and inherited assignments must agree. Only new groups receive a new split. Retraining fits once on the full union without self-play. Empty, incompatible or damaged data and an allowance too small for an update fail explicitly. Set `evaluation` to `null` to skip comparisons too.

## Configure a run

Start from [go-run.json](go-run.json), [go-cnn-run.json](go-cnn-run.json) or [othello-run.json](othello-run.json). Paths to recipes are relative to the settings file. The expanded settings and model specification are saved in `run.json`. Each source can contain a fixed Boards configuration, a saved game with a selected head or a board generator recipe. A program, the board produced by running it and a model's supported programs have different roles.

| Field | Effect |
| --- | --- |
| `seed` | Unsigned 64-bit seed. Task index, split and stream name determine each random stream independently of scheduling. |
| `modelSeed` | Unsigned 64-bit seed for initializing weights. Defaults to `seed`. Vary it to compare initializations on the same scheduled tasks. |
| `sources` | Each entry has a `recipe` object or filename and optional `weight` (positive integer), `family` and `lineage` fields. Weights define a repeating schedule. Weights 2 and 1 give the first source two games and the second one game per cycle. |
| `alternatives` | Additional recipe objects or filenames explicitly accepted by the model. These supply no training games. |
| `encoder` | Registered Rust encoder. Both Go networks use `go-graph-v1`, which encodes observations in vertex order. Othello uses `othello-v1`. All sources and alternatives must have compatible ordered channel layouts. |
| `network` | `residual-graph-v1` takes `width` and `layers`. `residual-cnn-v1` defaults to `width` 64, `layers` equal to the longest side and `kernelSize` 3 (odd and at least 3). `pointwise-v1` takes `width` and requires a single value and a single extra action. Graph and CNN models can keep `auxiliary: true` when `training.ownership` is zero. This preserves the ownership head for transfer and leaves its weights unchanged during fitting. By default the head exists only for positive ownership loss. |
| `grid` | Required for CNNs only. See [Size a grid](#size-a-grid) for `sideLens`, `embedScale` and `connPx`. |
| `search` | Set `games` per iteration, full `visits`, optional `cheapProbability`, `cheapVisits`, random `opening` length and `maxEvents` safety limit. Choose [`initialGames` and `teacherPolicy`](#choose-the-self-play-teacher) for self-play. |
| `training` | `steps` and `batch` count optimizer steps and sampled decisions per step. `windowGames` bounds the training games in the replay window. `samplesPerFresh` limits optimizer rows per new training row in that window. |
| `evaluation` | Set `pairs`, `visits`, optional `ms` for a second comparison, `opening`, a map of `opponents` to thresholds and the `incumbent` threshold. Set the entire section to `null` for training without automatic promotion, including multiplayer Go. |

### Choose the self-play teacher

The teacher is the evaluator used inside MCTS. A fresh run starts with **uniform MCTS** entirely in Rust. At each decision the evaluator assigns equal priors to legal next actions and estimates zero utility for every seat. Search still uses terminal results, exploration noise and visit counts. For example, a Go site choice and a subsequent color choice each get their own uniform prior. The seeded `initial.pt` initializes the learner. A `--warm-start` run uses the supplied weights for both the initial teacher and the learner.

Set `search.initialGames` to a positive integer, or override it with `--initial-games N`. The default is `search.games`. The trainer collects exactly N games in iteration one before training. Each subsequent iteration collects `search.games` games. With the Go starter, this command collects 50 games, trains once, then uses the new network for 32 games and trains again.

```powershell
& $python -B training/train.py --config training/go-run.json --run checkpoints/go/first50 --initial-games 50 --iterations 2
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

### How training examples are formed

1. The [runner](../src/ai/runner/play.rs) schedules whole games and fixes the teacher for the iteration. Matches accept `--against random` in every game and `--against random-no-eye-fill` in Go. These algorithms supply no visit distribution and cannot act as training teachers.
2. Training mixes 20% Dirichlet noise into root priors. Early self-play samples complete moves by visit count, then chooses the leading candidate once the ply reaches half the vertex count rounded down. Opening moves, forced moves, recovery, chance events and cheap searches stay in the [record](../Architecture.md#self-play-records-and-replay) without policy targets.
3. At each genuine choice along the selected path, [Rust](../src/ai/runner/targets.rs) records legal actions and raw and adjusted visits. It subtracts forced exploration from lower-visit actions at the root. A legal action can have zero target mass. One search budget covers the full decision, so later choices may have much less evidence. Each row also records inherited outgoing visits and any forced root increments. Replay recomputes adjusted targets from these counts.
4. The [objective](batches.py) combines masked policy cross-entropy, mean squared error across utility channels and optional ownership cross-entropy averaged over real vertices. Each decision divides its weight equally among trained prefixes. Go targets use stable seat order. A sole winner receives +1, tied leaders 0 and other seats −1. A draw gives everyone 0. Othello uses the acting seat's scalar.
5. Go ownership labels distinguish neutral sites, stones by color and empty territory by color. For C colors the auxiliary head has `2C + 1` classes. The starters use weight 0.2. Missing labels are ignored. The [export](portable.py) emits site logits, extra action logits and utilities only.

### Sampling and validation

`training.splitBy` defaults to `game`. The `validation` fraction defaults to 0.15. All decisions and prefixes from one lineage stay together. Boards JSON saves and `replay --extract` carry `lineage` across copies, head changes and revisions. For an external tree without this field, set the same source `lineage` on each revision. Otherwise the whole tree digest groups its heads, and an edited tree has a different digest. For generated games the lineage uses recipe, seed, split and task index.

Choose `topology` to hold out boards. Transposed ordinary rectangles share a group. Other graphs use ordered adjacency. With a single topology there may be no validation set. A small number of groups can hold out an entire source. `validation: 0` disables new holdouts while preserving existing assignments. The trainer reports missing and held-out sources before fitting and omits validation metrics when there are no validation rows.

The [window](data_window.py) keeps up to `windowGames` training games and up to `max(1, round(windowGames × validation))` validation games separately. The [split ledger](splits.py) retains earlier assignments after eviction. `dataset.json` reports fresh and retained counts by family, the original run and source indices, split coverage, distinct seeds, starts, trajectories, topologies, raw and feature bytes, endings and search statistics by prefix. Inspect `sharedTreeStarts` for saved paths that appeared on both sides of a split with conflicting lineage IDs.

A `family` is a stable sampling ID. Supply an explicit name such as `rectangles` to reference it in `training.familyWeights`. Defaults use `recipe:<digest>` or `tree:<lineage>`. Those prefixes are reserved. Give unrelated recipes distinct IDs, even across imported runs. Separate names can distinguish uses of the same recipe. For a 3-to-1 ratio in the Go starter use `"familyWeights": {"rectangles": 3, "9x9": 1}`. Weights default to one and normalize over the families with retained training rows. Each family’s actual selection probability is in `coverage.families`.

The [sampler](dataset.py) first chooses a family, independently of generation quotas. With `sampleBy: "game"` (default), it chooses a game uniformly, then a decision uniformly within that game. With `"decision"` every retained decision in the family has the same chance. Sampling uses replacement. A complete decision contributes all its trained prefixes.

`training.batch` counts decisions. `samplesPerFresh` grants row credit for each new training row retained in the window. The [optimizer](optimizer.py) stops at `steps` or when the next whole decision would exceed that credit. A partial batch can still produce an update. The [sampler state](sampling.py) preserves the exact deferred decision and blocked credit across resume and window eviction. Reaching the step limit carries only fractional credit.

`rawVisits` switches from adjusted to raw targets. `surprise` weights rows by one plus the policy KL divergence from the frozen starting candidate. `ownership` sets the auxiliary loss coefficient. `learningRate`, `decay`, `averageDecay` and `cacheMiB` control AdamW, decay per successful fit, averaging per update and the data cache. [Metrics](metrics.py) include loss weighted over all sampled rows, the mean of step losses, head sums and effective weight, batch sizes, family draws and weights, gradients, clipping and the binding limit. The first update also records value calibration and legal policy entropy by board size on each game’s first trainable prefix. Validation uses the original weights and reports head losses plus the uniform legal policy baseline overall and by family, size and prefix length.

### Paired evaluation

By default, evaluation divides the pairs evenly across the sources, assigning any remainder in source order. Training weights do not affect this schedule. Set `evaluation.pairsBySource` to an explicit array such as `[4, 2, 2]` for eight pairs over three sources. Every source needs at least one pair. Set `evaluation.reuseOpenings` to false to advance the match seed each iteration. It defaults to true.

Each pair reverses seats on the same setup and opening. A game with no player decisions is automatic. An automatic game excludes the whole pair, as does a pair in which one player never chose a move. Direct samples and searches both count. `scheduledPairs`, `pairs`, `excludedPairs`, `automaticGames` and the two players’ `decisions` distinguish scheduled games from evidence. An incomplete comparison is inconclusive and cannot promote. A changed opponent file fails verification even if its interface still matches.

[Promotion](promotion.py) scores eligible pairs using one point per win and half per draw. `confidencePenalty` multiplies the pooled standard error of pair means (`pairedSE`) and subtracts it from the score before checking each threshold. Every comparison must pass. [Results](evaluate.py) also show scores by source and seat. `fixedMixSE` estimates uncertainty conditional on the scheduled source mix when all pairs qualify and every source has at least two pairs. It is diagnostic. Reserve independent openings for final comparisons. Timing and numerical differences can affect search even at a fixed seed.

The exported `spec.gameConfigs` combines scheduled sources and `alternatives` for [model matching](../Architecture.md#model-discovery-and-the-ui). The separate `boards.training` metadata, exposed by `inspect` as `training`, identifies each declared source by family, recipe digest and keys, lists alternative keys, and reports cumulative sampled decisions in `drawsThisRun`. These counts describe this run alone. Warm-start weights can include earlier experience.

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

This model will accept new seeds of those programs. To also accept a particular fixed board, include its recipe in `alternatives`. For example, a random rectangle can generate a 9×9 result, but a fixed 9×9 constructor is a different program.

## Run the native tools directly

```powershell
$lab = ".\checkpoints\manual"
New-Item -ItemType Directory -Force -Path $lab | Out-Null
& $runner describe --config training/go.json --encoder go-graph-v1
$info = & $runner inspect "$run\i-000001\candidate.onnx" | ConvertFrom-Json
$info.spec.gameConfigs | ConvertTo-Json -Depth 20
$info.training | ConvertTo-Json -Depth 20
& $runner selfplay --config training/go.json --model uniform --games 8 --visits 48 --seed 431 --output "$lab\games.jsonl"
& $runner replay --input "$lab\games.jsonl"
& $runner replay --input "$lab\games.jsonl" --audit training/go.json
& $runner replay --input "$lab\games.jsonl" --extract 0 "$lab\review.json"
& $runner selfplay --config "$lab\review.json" --branch 3 --model uniform --games 4 --output "$lab\branches.jsonl"
& $runner selfplay --config training/go.json --python $python --model "$run\i-000001\candidate.pt" --games 12 --workers 2 --games-per-worker 3 --batch-size 6 --output "$lab\network.jsonl"
& $runner match --config training/go.json --python $python --model "$run\i-000001\candidate.onnx" --against score-atari --visits 64 --games 60 --opening 4 --output "$lab\match.jsonl"
& $python -B training/evaluate.py "$lab\match.jsonl"
```

Standalone `selfplay` defaults to `--model uniform`. Use `--model default` to request the game's usual evaluator, or supply a registered ID or checkpoint path. Each invocation generates `--games` games with one evaluator. The Python trainer coordinates the switch between iterations.

`bind teacher` and `bind opponent` check registrations against the supplied recipes. `describe` prints `spec` and the identities and configuration keys of its `sources`. `inspect` reads the model ID, matching keys, specification and any training metadata without running inference. Cleg programs appear as normalized token sequences.

Use `preflight train` or `preflight match` with `--config`, `--grid`, `--seed`, `--start-index` and `--games` to check an indexed range without inference. For instance, after creating a CNN run, pass its frozen settings directly.

```powershell
$cfg = Get-Content -Raw "$run\run.json" | ConvertFrom-Json
$grid = $cfg.spec.grid | ConvertTo-Json -Compress
if ($PSVersionTable.PSVersion -lt [version]'7.3' -or $PSNativeCommandArgumentPassing -eq 'Legacy') { $grid = $grid.Replace('"', '\"') }
& $runner preflight train --config "$run\recipes.json" --grid $grid --seed $cfg.settings.seed --start-index 0 --games $cfg.settings.search.initialGames
```

Runner outputs are created exclusively. Choose new names when repeating a command. Use `--run` and `--start-index` or sorted `--indices` to give independently recorded self-play tasks unique IDs. The default split names are `train` and `match`. For equal-time matches replace `--visits` with `--ms`. The runner gives each worker one timed game and still batches across workers. Match game counts and starting indices must be even. Use `--opening 0` to let players act from the start. `rawOutcomes` includes every terminal game. Run `evaluate.py` on the match records to see only eligible pairs in the score.

- A fixed input is a full game configuration. A saved game uses the selected head, or a node specified by `--branch`. This restores the actual path, including chance, automatic moves and repetition history. Earlier moves receive no new targets. All current games can play with their [registered built-ins](../Readme.md#built-in-evaluators). Sampling algorithms are available in matches only. The `--sizes 6,8,6x8` shortcut is specific to Othello.
- [Generated inputs](go.json) use a Cleg board with `"sampling": "per-game"` or `"sampling": "fixed"` plus a 32-bit `seed`. For Quantum Go supply its ordinary configuration fields under `rules`, excluding the board and game ID. For Dots and Boxes use `"rules": {"selector": "(all quad)"}`. For graph Chess and Amazons use their graph settings and optionally `"randomized": true`. A separate stream controls opening or face generation. A failed setup reports the task and seed.
- **Replay** verifies masks, selected paths, visits, actors, chance outcomes, positions and terminal supervision. The saved board and events are sufficient. `--audit` also reruns the recipe. `--features` emits re-encoded observations, optionally with `--encoder ID` or `--learner run.json`. `--extract` writes a normal game JSON file for the Boards UI.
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
