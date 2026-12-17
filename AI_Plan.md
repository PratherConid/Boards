# Neural evaluation and self-play for Boards

**Implemented** — Rust search and replay across the nine games, batched PyTorch self-play and training for generalized Go (graph and convolutional networks) and Othello, and ONNX deployment in the browser, terminal and server. See the [training guide](training/Readme.md) to run it and [experiments](training/Experiments.md) for measured results. The [baseline](#where-boards-stands) documents the limitations of the earlier engine.

A player choosing a neural evaluator should be able to tell **which model will play, why it fits this game, and what it was trained on**. A trainer should be able to replay a recorded game without running the board generator or the original model again.

[CNN study and design](#convolutional-go-models) · [Goes findings](#findings-from-goes) · [Earlier engine](#where-boards-stands) · [Interfaces](#module-boundaries) · [Random setups](#sampling-a-game) · [Storage](#model-configuration-and-storage) · [Model selection](#can-this-model-play-this-game) · [Go network](#the-first-go-network) · [Training](#a-training-generation) · [Other games](#extending-to-other-games) · [Verification](#verification-and-remaining-work)

## Decisions

1. Separate **the recipe for sampling games**, **the resolved game that was played**, **the model's input and output contract**, and **the state of a training run**. They have different lifetimes and different equality tests.
2. Sample the setup once per scheduled game, independent of worker assignment. Share that setup across both games of a comparison pair. Draw and record actual chance outcomes as play progresses.
3. Match models by game configuration using a game-specific Rust comparison like Goes’ `weak_equal`. For Cleg boards compare the normalized program and rules. Ignore the seed and the generated graph in this comparison. A CNN additionally checks whether the sampled embedding fits its saved grid.
4. Rust owns rules, feature extraction, search, prediction caching and batch scheduling. Python defines each network once in PyTorch. Self-play uses that same module in evaluation mode. Export its inference graph to ONNX for local browser, terminal and server play.
5. Prove the complete training loop on two-seat Go and varied graph sizes first. Generalize the data contracts from day one. Add capabilities to individual models as they are trained and tested.

A graph model trained on `rectB(randInt(7, 13), randInt(7, 13));` matches every seed of that program under the same rules. A fixed `rectB(9, 9);` preset can use it too if the exporter lists that program as an alternative.

## Search and inference boundary

[Goes](https://github.com/PratherConid/Goes/blob/515d8d00ff6efa280737ee9cd841b2baeb34ecd7/ai/src/mcts/nn_server.cpp#L24-L81) and [KataGo](https://github.com/lightvector/KataGo/blob/d91ea855110dae533f0aada947b2b7d78cc8a4e1/cpp/neuralnet/nneval.cpp#L791-L944) collect independent requests and execute one network forward per batch. Goes shares LibTorch layers with training. KataGo uses specialized native inference backends. Boards uses the same PyTorch module for optimization and native neural self-play. A long-lived Python worker evaluates batches. Rust contains the game and search logic. ONNX Runtime executes the deployment graph.

```text
Rust game + search
   ├─ local heuristic or sampled player → answer
   └─ request observation, suspend this search
        ├─ self-play → Rust batch scheduler → PyTorch, CPU or CUDA
        └─ local play → JS worker → ONNX Runtime, WASM or WebGPU
      resume with raw policy logits and utilities
```

- A search yields a typed observation on an uncached evaluation. Preserve the traversal, RNG, ordered selection prefix, budget and pending backup while suspended. Complete the pending visit once. Reject stale, malformed or nonfinite replies and release speculative positions on cancellation. Keep the state of each branch local to its search.
- The same search code drives native and browser play. A built-in evaluator needs no external runtime. One interactive game can have just one outstanding request. Native self-play batches across independent games with one sequential search per tree. A bounded queue and time limit let a partial batch run even when few games remain.
- Group by model identity and input contract. Cache raw predictions before legality, exploration and root noise. Merge duplicate misses and route every answer back to the corresponding request. Report actual forward calls, examples per call, hits, throughput and waiting time. A loop over one network call per graph does not count as batched execution.
- Each network has a typed tensor contract. The graph contract packs variable-size boards into disjoint components with offset edges and a graph index per vertex. Reductions are per component. All games using this contract share the packing code. Network layers, activation functions and pooling semantics are defined in PyTorch. The model returns scores for sites and extra actions plus seat values. Rust applies the game-specific mapping and exact mask.
- Exchange packed tensors with the resident Python process once per batch. Keep board reconstruction, legal move generation, search and recording in Rust. The training controller also owns optimization, export, validation and generation recovery.
- Use the [PyTorch ONNX exporter](https://docs.pytorch.org/docs/stable/onnx_export.html) with variable vertex, edge and sample counts. Use [ONNX Runtime Web](https://onnxruntime.ai/docs/tutorials/web/ep-webgpu.html) in the browser worker. Default to WebAssembly for [single-position search](training/Experiments.md#browser-inference). Offer WebGPU as an opt-in with CPU fallback. Keep local weights private and load the runtime only for neural play. Compare live PyTorch and deployed models on the same observations, including disconnected graphs, isolated vertices and mixed sizes.

## Convolutional Go models

### What Goes computes

I traced the training, search and serving paths at [Goes revision `d6cc22a`](https://github.com/PratherConid/Goes/blob/d6cc22a938b42d8e6c9257def534f68a9b5e13b1/ai/Readme.md). This study uses the two plain residual CNNs. [UNet2D](https://github.com/PratherConid/Goes/blob/d6cc22a938b42d8e6c9257def534f68a9b5e13b1/ai/src/model/unet2d.cpp#L42-L157) is another architecture with power-of-two padding, downsampling, skip connections and channel normalization.

1. [Choose the input box](https://github.com/PratherConid/Goes/blob/d6cc22a938b42d8e6c9257def534f68a9b5e13b1/ai/src/train.cpp#L282-L350). Automatic selection uses the embedding dimension. Two and three axes get the corresponding CNN. Other dimensions get the GNN. Forced-pass-only games require a history-aware Transformer in Goes. A reference draw supplies default bounds. The trainer can override them with `--side-lens`, `--embed-scale` and `--n-bound`. The [saved descriptor](https://github.com/PratherConid/Goes/blob/d6cc22a938b42d8e6c9257def534f68a9b5e13b1/ai/src/model/model_config.cpp#L6-L60) fixes the feature layout, shape and scale for [serving](https://github.com/PratherConid/Goes/blob/d6cc22a938b42d8e6c9257def534f68a9b5e13b1/ai/src/server.cpp#L309-L335) and [resume](https://github.com/PratherConid/Goes/blob/d6cc22a938b42d8e6c9257def534f68a9b5e13b1/ai/src/train.cpp#L481-L510).
2. [Map each vertex to a slot](https://github.com/PratherConid/Goes/blob/d6cc22a938b42d8e6c9257def534f68a9b5e13b1/ai/src/model/features.cpp#L19-L92). Goes [rounds nonnegative coordinates](https://github.com/PratherConid/Goes/blob/d6cc22a938b42d8e6c9257def534f68a9b5e13b1/ai/src/game/board_config.cpp#L45-L65) with `floor(x * scale + 0.5)`, checks the declared box, rejects collisions and indexes the first axis fastest. In 3D, `s = x + W * (y + H * z)`. Replay stores [per-vertex rows](https://github.com/PratherConid/Goes/blob/d6cc22a938b42d8e6c9257def534f68a9b5e13b1/ai/src/training/replay_buffer.cpp#L57-L82) and scatters when sampling. Padding a board for every recorded decision would waste space.
3. [Build channels](https://github.com/PratherConid/Goes/blob/d6cc22a938b42d8e6c9257def534f68a9b5e13b1/ai/src/model/input_descr.cpp#L14-L65) for occupancy, legal placements by color, liberties, group size, turn, passes, finite placement budgets and optional earlier boards. The node bound determines some feature scales and widths. An extra validity channel distinguishes an empty intersection from a hole. [Optional edge imagery](https://github.com/PratherConid/Goes/blob/d6cc22a938b42d8e6c9257def534f68a9b5e13b1/ai/src/model/features.cpp#L133-L220) draws segments between cell centers on a finer lattice. Sample along the longest axis, interpolate onto neighboring pixels, combine by maximum and fold each cell's subpixels into `connPx^dimension` channels. Lines can cross holes.
4. [CNN2D](https://github.com/PratherConid/Goes/blob/d6cc22a938b42d8e6c9257def534f68a9b5e13b1/ai/src/model/cnn2d.cpp#L6-L80) and [CNN3D](https://github.com/PratherConid/Goes/blob/d6cc22a938b42d8e6c9257def534f68a9b5e13b1/ai/src/model/cnn3d.cpp#L6-L72) reshape channels to `[B,C,H,W]` or `[B,C,D,H,W]`. A pointwise convolution and ReLU feed one residual block per cell along the longest side. Each block computes `relu(h + conv2(relu(conv1(h))))`. Both biased convolutions preserve spatial size, with default kernel side 3 and width 64. No normalization or downsampling occurs in these stacks. Holes participate in the convolutions. With S cells, L blocks and width F, the leading multiply count per position is about `2 L S F² k^dimension`. Doubling the resolution can increase both S and L.
5. [Heads](https://github.com/PratherConid/Goes/blob/d6cc22a938b42d8e6c9257def534f68a9b5e13b1/ai/src/model/heads.cpp#L4-L57) score stone-major placements and pool a pass field by attention. The legal mask excludes invalid placements. Mean and maximum features feed pairwise win/draw/loss predictions. Ownership distinguishes neutral, occupied and territory by color. [Training](https://github.com/PratherConid/Goes/blob/d6cc22a938b42d8e6c9257def534f68a9b5e13b1/ai/src/train.cpp#L523-L555) also supervises point totals. [Search](https://github.com/PratherConid/Goes/blob/d6cc22a938b42d8e6c9257def534f68a9b5e13b1/ai/src/mcts/mcts.cpp#L257-L293) gathers predictions back into vertex order.

### Checks on the reference implementation

- **Padding matters.** I ran the native CPU CNN with one 5×5 board on 9×5 and 9×9 canvases, nine blocks, width 16, identical initialized weights and three constant vertex channels. Illegal policy mass stayed zero. Pass probability changed from 0.017994 to 0.017688 and the first rank probability from 0.470072 to 0.466888. Both pooling heads see padding. On the same canvas, adding a second position to the batch changed the first policy by less than 6×10⁻⁹.
- **Edge pixels are lossy.** For three collinear sites, edges {01,12} and {02,12} gave identical images at subpixel sides 1, 2 and 3. Conversely, 128 seeds of Boards’ `randConnBishopOrtho_rect_13_13_0.1` had the same coordinates and 128 different edge sets. Use edge channels when connections vary. Keep the GNN available when exact connectivity matters.
- **Seeds and concurrency matter.** The [self-play workers](https://github.com/PratherConid/Goes/blob/d6cc22a938b42d8e6c9257def534f68a9b5e13b1/ai/src/training/self_play.cpp#L180-L271) keep their boards as games finish. My variable rectangle run produced 385 games on 64 seeds, with 2–13 games per seed and 24 distinct vertex counts. Boards draws per scheduled game and shares a draw for a paired match. [The inference thread](https://github.com/PratherConid/Goes/blob/d6cc22a938b42d8e6c9257def534f68a9b5e13b1/ai/src/mcts/nn_server.cpp#L24-L81) drains pending requests immediately. Raising a batch limit alone can have little effect.

I ran the Goes trainer on one RTX 5090 with a single inference thread, width 64, kernel side 3, 16 full visits, cheap-search probability zero and a two-plies-per-vertex cap. Rates divide total neural positions by the [reported self-play seconds](https://github.com/PratherConid/Goes/blob/d6cc22a938b42d8e6c9257def534f68a9b5e13b1/ai/src/train.cpp#L870-L911) over iterations two and three, including trajectory writing and excluding optimization and the initial uniform iteration. Each iteration targeted twice the number of active games. Different runs had fresh weights and games. These are throughput observations, with no strength comparison.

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

### The coordinate choice for Boards

[Goes’ C++ triangular lattice](https://github.com/PratherConid/Goes/blob/d6cc22a938b42d8e6c9257def534f68a9b5e13b1/ai/src/game/board_config.cpp#L1506-L1538) replaces the [display coordinates](https://github.com/PratherConid/Goes/blob/d6cc22a938b42d8e6c9257def534f68a9b5e13b1/shared/boardConfig.ts#L1856-L1878) with integer axial coordinates. Boards already has a [single floating-point embedding](src/core/cleg/boards/lattices.rs#L26-L50). Read each vertex's original `position` from the resolved graph, before camera transforms. Keep board construction, rendering, IDs and adjacency unchanged.

For each axis subtract that axis's minimum across the board, multiply by a finite positive `embedScale`, then round to the nearest integer, with halves rounded up. Translate **before** rounding. The required side length is one plus the maximum resulting coordinate. Anchor the minimum at zero even for a positive origin. Use the model's full side lengths for strides. This also defines which side receives padding. Do this in one Rust routine for native and WASM. Python receives slot indices.

I compiled all 71 Boards Cleg presets at seed zero. Of 28 two-dimensional and 38 three-dimensional embeddings, 40 had distinct slots at scale 1 and all 66 did at scale 2. The five four-dimensional presets remain graph inputs. Scale 2 used a median 4.26 cells per vertex in 2D and 19.55 in 3D, reaching 156 in the sparsest 3D case. These samples give useful starting points, without guaranteeing that a new program or seed will fit.

| Preset | Vertices | Excess vertices sharing cells at scale 1 | Smallest box at scale 2 |
| --- | ---: | ---: | --- |
| `rect_9_9` | 81 | 0 | 17×17 |
| `trihex_5` | 91 | 9 | 21×18 |
| `twsq_7_7_2` | 196 | 16 | 33×33 |

### Implementation plan

The [training guide](training/Readme.md#convolutional-go) and [starter configuration](training/go-cnn-run.json) exercise this design.

- Use an explicit grid descriptor alongside the network in the saved specification. `sideLens` is ordered [width, height] or [width, height, depth]. Default `embedScale` to 1 and `connPx` to 0. Keep the existing Go encoder and game-configuration keys. Validate the concrete embedding separately for each model. Reject wrong dimensions, overflow, out-of-box coordinates and collisions. Report the offending vertices and distinguish exact overlaps, which increasing the scale cannot fix. Avoid silent clipping, reseeding and architecture changes.
- Build static geometry once per game and model. Keep per-decision features, training targets and action IDs in vertex order. Include the slot mapping and relevant connections in prediction reuse. Keep recorded trajectories independent of the network so they can train a graph model or a grid model.
- Implement `residual-cnn-v1` in PyTorch with one trunk parameterized by dimensionality. Default to width 64, kernel side 3 and as many blocks as the longest side. Allow a shorter stack for sparse or large boxes. Batch independent games in one forward pass. Carry validity and optional subpixel edges through the input. Broadcast global context at real sites. Preserve the ability to transmit information through holes.
- Gather site and ownership outputs in original vertex order. Restrict attention for extra actions and mean/max value pooling to real vertices. Padding may still influence neighboring features through the convolutions. Retain Boards’ selection prefixes, conditional color choice, Finish action, exact Rust legality mask and per-seat utilities. Use the existing policy, utility and optional ownership losses, optimizer, replay and promotion path.
- Offer [training-time grid reorientation](training/orientation.py). The [Goes trainer](https://github.com/PratherConid/Goes/blob/d6cc22a938b42d8e6c9257def534f68a9b5e13b1/ai/src/train.cpp#L82) reuses each input as recorded. In Boards, generalized Go depends on adjacency and has no forward direction. We can reflect the lattice and permute equal-length axes without changing the game. Apply the same transformation inside each cell to its edge pixels. Reindex slots so vertex rows, legal decisions and ownership targets retain their meaning. This is useful even when the graph itself has no symmetries. Leave the original coordinates, validation, export and search untouched.
- Verify isolated and batched evaluation, non-square and non-cubic shapes, translated and sparse embeddings, failed fits, paired models and recovery. Compare PyTorch with dynamic ONNX deployment on actual observations. Measure end-to-end GPU self-play separately from training speed.

### Checks on Boards

The [Rust mapper](src/ai/grid.rs) owns sizing, collisions, fit and slot assignment. Across the 71 presets, a separate calculation from WebAssembly-generated vertices agreed with the native sizing command, including 128 draws each for 19 randomized presets. I also compared the edge channels of eight small 2D and 3D examples with the reference C++ implementation at subpixel sides 1 through 4. The resulting float32 images matched exactly.

The [grid tests](src/ai/grid/tests.rs) check translations, cell order, holes, overflow and cache identity. [Training tests](training/test_training.py) cover mixed boards, reorientation, sparse 3D replay, optimization and dynamic ONNX export. See [the CNN experiments](training/Experiments.md#convolutional-go) for the effects of model size, orientation, batching and training on different board families. A separate before-and-after run of the existing graph model reproduced all 72 records by index, including 7,116 plies and 7,080 training targets.

On identical first-generation examples, grid reorientation reduced the held-out mean squared error for seat utilities from 0.840 to 0.589. I enabled it in the starter. After five generations, a run with reorientation and a higher initial learning rate scored 56/128 at equal visits and 40/64 at 50 ms per move against the existing graph model on 8×8 and 9×9. Both used CPU ONNX inference. These results depend on the search budget, family and hardware. In particular, the separate lattice model fit every board in its training mixture but lost all 24 fresh games on `twsq_7_7_2` against Score and atari. Check playing strength by family separately from the compatibility test.

## Findings from Goes

I reviewed the [project guide](https://github.com/PratherConid/Goes/blob/515d8d00ff6efa280737ee9cd841b2baeb34ecd7/Readme.md), [AI guide](https://github.com/PratherConid/Goes/blob/515d8d00ff6efa280737ee9cd841b2baeb34ecd7/ai/Readme.md), trainer, self-play, match runner and inference server at Goes revision `515d8d0`. The links in this section pin that revision.

### Random boards and repeatability

- [Training](https://github.com/PratherConid/Goes/blob/515d8d00ff6efa280737ee9cd841b2baeb34ecd7/ai/src/train.cpp#L757-L765) draws a reference board with a fresh seed, ignoring the configured `boardSeed`. Its embedding helps choose the architecture and default input bounds. [Explicit bounds](https://github.com/PratherConid/Goes/blob/515d8d00ff6efa280737ee9cd841b2baeb34ecd7/ai/src/train.cpp#L326-L350) can cover a larger family. One sample cannot establish the largest board a program might generate.
- [Self-play](https://github.com/PratherConid/Goes/blob/515d8d00ff6efa280737ee9cd841b2baeb34ecd7/ai/src/training/self_play.cpp#L182-L265) draws a distinct 32-bit seed for each worker, builds the boards and checks that each fits **before** starting the threads. A worker reuses its board for subsequent games. Worker count therefore limits board diversity. At a fixed completed-game quota, faster boards can also contribute more games.
- [Matches](https://github.com/PratherConid/Goes/blob/515d8d00ff6efa280737ee9cd841b2baeb34ecd7/ai/src/match.cpp#L282-L304) sample one board per pair and check it against both models. The two games swap seats. A [server request](https://github.com/PratherConid/Goes/blob/515d8d00ff6efa280737ee9cd841b2baeb34ecd7/ai/src/server.cpp#L213-L229) needs the actual board seed even though the model lookup ignores it.
- [Input validation](https://github.com/PratherConid/Goes/blob/515d8d00ff6efa280737ee9cd841b2baeb34ecd7/ai/src/model/features.cpp#L29-L72) checks embedding dimension, vertex count, scaled extent and collisions between vertices assigned to the same slot. Even Goes’ [GNN](https://github.com/PratherConid/Goes/blob/515d8d00ff6efa280737ee9cd841b2baeb34ecd7/ai/src/model/gnn.cpp#L9-L74) uses the slot layout. A new seed can fail after a rules match. Two seeds can also produce the same board.
- [Goes documents differences](https://github.com/PratherConid/Goes/blob/515d8d00ff6efa280737ee9cd841b2baeb34ecd7/ai/Readme.md#differences-from-the-typescript-engine) between the displayed coordinates and the learning engine's embedding. Some boards use integer coordinates for inference. Matching adjacency alone cannot certify coordinate-dependent features. Boards can share the Rust constructor between browser and training.

### Three comparisons hidden behind “same game”

| Question | Goes behavior | Consequence for Boards |
| --- | --- | --- |
| Can I resume training? | [Resume](https://github.com/PratherConid/Goes/blob/515d8d00ff6efa280737ee9cd841b2baeb34ecd7/ai/src/train.cpp#L481-L498) checks equality of serialized game and model configurations. [Parsing](https://github.com/PratherConid/Goes/blob/515d8d00ff6efa280737ee9cd841b2baeb34ecd7/ai/src/game/game_config.cpp#L162-L183) normalizes Cleg formatting. | Compare resolved training contracts and saved state. Explicitly distinguish resume, warm start and retraining from records. |
| Can a model serve this request? | [Weak equality](https://github.com/PratherConid/Goes/blob/515d8d00ff6efa280737ee9cd841b2baeb34ecd7/ai/src/game/game_config.cpp#L11-L60) checks the normalized program, seat and color counts, ordered turns including protected and friendly colors, ownership pairs, passing, suicide, scoring, komi, ko and which budgets are finite. It ignores seed, ply cap and numerical budget values. | Use a game-specific comparison for serving. Keep the training configuration and any additional matching configurations with the model. |
| Can I reuse a running session? | [Session reuse](https://github.com/PratherConid/Goes/blob/515d8d00ff6efa280737ee9cd841b2baeb34ecd7/ai/src/server.cpp#L349-L404) checks the model directory tag and a common move prefix when reusing a session ID. One directory can serve several boards. | Require the actual resolved game and branch as well. A directory or an equal move prefix cannot identify a board. |

[Run creation](https://github.com/PratherConid/Goes/blob/515d8d00ff6efa280737ee9cd841b2baeb34ecd7/ai/src/train.cpp#L471-L479) hashes the model config, game config and a timestamp. The resulting directory identifies one run. Its [files](https://github.com/PratherConid/Goes/blob/515d8d00ff6efa280737ee9cd841b2baeb34ecd7/ai/Readme.md#checkpoint-directories-and-matching) separate the joint config, iteration trajectories, periodic playable exports and private trainer state. The most recent resumable iteration can be newer than the most recent published weights.

The [server index](https://github.com/PratherConid/Goes/blob/515d8d00ff6efa280737ee9cd841b2baeb34ecd7/ai/src/server.cpp#L252-L338) scans once, takes the first matching directory and lazily loads that directory's newest retained export. Optional `extra_configs` can admit another board program if rebasing its program passes the remaining weak checks. This lets a model trained on varying rectangles serve a fixed 9×9 preset. Directory enumeration order is a poor way to choose between overlapping models.

### Self-play and learning

- [Workers](https://github.com/PratherConid/Goes/blob/515d8d00ff6efa280737ee9cd841b2baeb34ecd7/ai/src/training/self_play.cpp#L216-L290) pause at ply boundaries. Unfinished games can continue under new weights. The [trajectory writer](https://github.com/PratherConid/Goes/blob/515d8d00ff6efa280737ee9cd841b2baeb34ecd7/ai/src/train.cpp#L873-L904) records the finishing model. That field alone cannot identify which evaluator produced each earlier target.
- [Each new game](https://github.com/PratherConid/Goes/blob/515d8d00ff6efa280737ee9cd841b2baeb34ecd7/ai/src/training/self_play.cpp#L259-L290) can vary even when a worker reuses its graph. Goes samples an opening length and optionally a multiplier of the vertex count for the ply bound. It takes the smaller of the sampled and configured limits. The trajectory saves the board seed and played plies but omits the sampled limit.
- [Openings and searches](https://github.com/PratherConid/Goes/blob/515d8d00ff6efa280737ee9cd841b2baeb34ecd7/ai/src/training/self_play.cpp#L292-L368) distinguish policy-only openings, cheap searches, full searches and reduced effort in decided positions. [Surprise weighting](https://github.com/PratherConid/Goes/blob/515d8d00ff6efa280737ee9cd841b2baeb34ecd7/ai/src/training/self_play.cpp#L58-L132) can give an initially zero-weight **searched** ply a training row. Opening moves remain in the history. A decision's presence in a trajectory and its weight in training are separate.
- [Replay](https://github.com/PratherConid/Goes/blob/515d8d00ff6efa280737ee9cd841b2baeb34ecd7/ai/src/training/self_play.cpp#L370-L395) rebuilds features from the board, moves and saved search data. It removes the ply bound during reconstruction because the recorded line already respected it. Boards should persist the actual sampled bound, especially when remaining time in plies becomes a feature.
- [Value targets](https://github.com/PratherConid/Goes/blob/515d8d00ff6efa280737ee9cd841b2baeb34ecd7/ai/src/training/self_play.cpp#L123-L149) mix the final pairwise result with three estimates over different future horizons. Even a searched move with zero training rows can influence earlier targets. Retain the intermediate search estimates if using this technique. In Boards a horizon should count played decisions, never clicks or random resolutions.
- [Training](https://github.com/PratherConid/Goes/blob/515d8d00ff6efa280737ee9cd841b2baeb34ecd7/ai/Readme.md#training-loop) samples a growing window, limits training relative to new data and exports averaged weights. [Final ownership](https://github.com/PratherConid/Goes/blob/515d8d00ff6efa280737ee9cd841b2baeb34ecd7/ai/Readme.md#ownership-head-per-location-final-owner) distinguishes occupied sites from empty territory by stone color. [Pairwise rank](https://github.com/PratherConid/Goes/blob/515d8d00ff6efa280737ee9cd841b2baeb34ecd7/ai/Readme.md#rank-head-pairwise-outcome-probabilities) estimates outcomes separately. Expected score difference does not determine win probability.
- [Forced-pass-only Go](https://github.com/PratherConid/Goes/blob/515d8d00ff6efa280737ee9cd841b2baeb34ecd7/ai/src/train.cpp#L312-L317) requires the history-aware Transformer in Goes. Its [history input](https://github.com/PratherConid/Goes/blob/515d8d00ff6efa280737ee9cd841b2baeb34ecd7/ai/Readme.md#transformer-architecture) uses a different descriptor from the current position. Boards should declare how much history an encoder consumes and keep exact rule history available to search for every model.

### Checks against the implementations

I ran small CPU experiments in isolated scratch directories to test the contracts. The counts describe these samples only.

**Worker assignment.** I ran Goes with `rectB(randInt(4, 6), randInt(4, 6));`, a 6×6 input envelope, two game workers, a two-layer GNN and eight games per iteration. Across the first three iterations all 24 games used just two board seeds, split 14 and 10. The first iteration used the uniform evaluator. Iterations two and three used models 1 and 2 even though only exports 2 and 3 were retained. Changing the hidden width from 16 to 20 failed resume with a field-level diff. With the original width, resume restored the counters, reconstructed 185 recent rows out of 575 and used **two new board seeds** for the next eight games. A resumed trainer need not reproduce its old board pool.

**Paired evaluation.** I played the Goes exports from iterations 2 and 4 against each other on eight reversed pairs with seed 2026, 12 visits and a 100-ply cap. Repeating with one worker reproduced the same output bytes. Switching to two workers preserved all eight board seeds and reversed assignments but changed the move sequences in all 16 games in this trial. [The match runner](https://github.com/PratherConid/Goes/blob/515d8d00ff6efa280737ee9cd841b2baeb34ecd7/ai/src/match.cpp#L329-L340) seeds each worker's search and hands out games as threads finish. Replaying saved outcomes and rerunning a search are separate guarantees.

**Retraining.** A fresh 20-channel GNN retrained on the first recorded iteration and copied its trajectory byte for byte. With CNN2D as the destination, the same request instead began new uniform self-play. [Retraining](https://github.com/PratherConid/Goes/blob/515d8d00ff6efa280737ee9cd841b2baeb34ecd7/ai/src/train.cpp#L817-L842) looks up files by the destination architecture's prefix. Give datasets an identity independent of the network and report an empty or incompatible source before starting any games.

**Generator identity.** I compared ordered adjacency lists from the Goes C++ Cleg evaluator and the Boards Rust evaluator on the same source and each seed from 0 through 255. All 768 comparisons agreed. This checks these programs only. It says nothing about embedding equality or future generator revisions.

| [Boards preset](public/board_presets/) | Distinct vertex counts | Distinct ordered adjacency lists |
| --- | ---: | ---: |
| [Random rectangle](public/board_presets/rect_7_7_to_13_13.cleg) | 28 | 49 |
| [Two layers with random links](public/board_presets/randConnBishopOrtho_rect_13_13_0.1.cleg) | 1 | 256 |
| [Decorated rectangle](public/board_presets/decorated_rect_13_13_0.3.cleg) | 1 | 256 |

I then used seeds 0–199 for training and 200–255 for validation, comparing the ordered edge lists. **54 of 56 held-out rectangle samples repeated a training board**. Neither other generator repeated a training board in that split. Holding out seeds alone says little about generalization to new boards. Grouping by vertex count can also put different graphs in the same cache entry. Track seeds, realized boards and families separately.

**Feature compatibility.** I exercised both Goes equality functions and [descriptor construction](https://github.com/PratherConid/Goes/blob/515d8d00ff6efa280737ee9cd841b2baeb34ecd7/ai/src/model/input_descr.cpp#L14-L66) on the 9×9 preset with no optional history or connection channels.

| Request change | Weak match | Strong match | Independently derived input widths |
| --- | --- | --- | --- |
| Reformat Cleg whitespace | Yes | Yes | 18 → 18 |
| Change only seed or only ply limit | Yes | No | 18 → 18 |
| Change only komi, suicide or scoring | No | No | 18 → 18 |
| Replace 9 by the expression `3*3` in the constructor | No | No | 18 → 18 |
| Change the first global placement limit from unlimited to zero | No | No | 18 → 18 |
| Change that limit from 3 to 7 | Yes | No | 20 → 21 |

The [server](https://github.com/PratherConid/Goes/blob/515d8d00ff6efa280737ee9cd841b2baeb34ecd7/ai/src/server.cpp#L315-L331) uses the **saved** descriptor, so the last case does not inherently cause a dimension error. With two saved budget channels, [the encoding](https://github.com/PratherConid/Goes/blob/515d8d00ff6efa280737ee9cd841b2baeb34ecd7/ai/src/model/features.cpp#L236-L245) gives the same pair of zeros for 2, 3 and 7 remaining placements. A model can run yet have lost a distinction the rules need. For the first Go encoder, compare the configured limits exactly.

**Rule history.** I replayed the following branches in the Boards Rust engine on the line `A—B—C—D—E` with alternating seats, situational superko, forced passes only, no suicide, zero komi, area scoring and a nine-ply limit. Start with an empty board and Black first.

| First seven plies | Next legal choices for White | After White plays C | Result at ply 9 |
| --- | --- | --- | --- |
| `A E C B D E D` | A or C | Black must play A | Black wins 5–0 |
| `A E D B C E D` | A or C | Black must pass | White wins 3–2 |

At ply 7 the board, the previous two boards, turn, captures, pass count and current legal mask agree. In the second line Black A after White C would repeat ply 3. White A instead allows Black C to win in both lines. Thus even the optimal value can differ. Preserve the [branch's actual history](src/games/go/history.rs) through replay and search. A truncated neural input is an approximation. Never use its equality to merge rule states.

## Where Boards stands

This section describes the starting revision `e199017` and the limitations that motivated this work.

The earlier [Rust search](src/ai/search.rs) and [runner](src/ai/runner/play.rs) already supported self-play with a search evaluator, chance events, automatic moves, consecutive turns, tree reuse and optional cheap decisions. [Target generation](src/ai/runner/targets.rs) keeps the legal IDs, raw and adjusted visits and the selected prefix. The game stores final seat utilities. An example received its actor's utility.

I checked the release runner at Boards revision `48c88e8` with seed 2301 and 16 visits per move. I repeated each batch with one and two workers, sorted by game index and compared the entire parsed records. The records matched and passed the earlier TypeScript verifier. Counts are for one pass.

| Setup | Games | Examples | Examples with a draft | Recorded chance events |
| --- | ---: | ---: | ---: | ---: |
| Standard 5×5 Go | 8 | 327 | 0 | 0 |
| 5×5 Go with three seats, two color choices per turn and an 85-ply limit | 8 | 1,134 | 459 | 0 |
| 4×4 Quantum Go with random resolution and touch autocollapse disabled | 8 | 445 | 288 | 142 |
| Chess with randomized opening seed 42 | 2 | 140 | 66 | 0 |

All four lacked a neural encoder. Two more Go games with the direct `random-no-eye-fill` player yielded **zero** training examples because they never searched. Use direct players as opponents or benchmarks. A search teacher such as `score-atari` can supply policy targets through the existing [training encoder hook](src/ai/registry.rs) once a Go encoder is registered.

I repeated the worker-count comparison with 600 visits and runner seed 38507 on a 19×19 grid (12 games) and the 338-vertex two-layer preset with Cleg seed 2026 (14 games). The indexed records again matched, including all 16,686 examples. This tests fixed-visit CPU runs on the same build. A wall-clock budget, a different numerical backend or parallel simulations within one tree can change a rerun. Replaying a record should work independently of all three.

I also ran 24 Othello games with the local `othello-v1` model (file SHA-256 prefix `40b216c9e581bf0a`), seed 431, 96 visits and sizes 2, 4, 6, 6×8, 8 and 10. One inline worker, two inline workers and two workers sharing batched inference produced different file orders but identical indexed records and 923 examples each. All replays passed. The four 2×2 games were terminal at the start and contributed zero examples. Keep this behavior when generalizing the runner.

| Boundary | Existing limitation | Change |
| --- | --- | --- |
| Setup | [The browser](src/web/setup/cleg-constructor.ts) builds a concrete board. [Go setup](src/games/go/web/setup.ts) passes that graph on. The [runner](src/ai/runner/options.rs) accepts one config or a list of Othello dimensions. A search seed does not resample a supplied board. | Carry the Cleg source and seed alongside the resolved graph. Use one Rust resolution path for interactive and headless play. |
| Recording | [The host](src/games/definition.ts) records resolved settings. The runner copies its input config. My chess sample recorded `{"game":"chess","seed":42}` even though [Rust already resolves the opening](src/games/chess/setup.rs). | Give each game one typed way to export its effective setup, including every generated choice. |
| Inference | [The pointwise model](src/ai/model.rs) accepts 16 signed bytes per vertex, returns one logit per vertex and a two-player scalar, and caches single rows. [The queue](src/ai/batch.rs) groups requests but the current forward pass still processes boards individually. | Preserve Othello as one implementation. Add graph input, typed heads, explicit action mapping and per-seat decoding. |
| Discovery | [Installed models](src/ai/node-models.ts) are checked using a default game. [Host filtering](src/ai/evaluators.ts) matches encoder IDs and prefers the first available network. | Validate file structure independently, then check applicability against the actual game in Rust. |
| Training | [Python training](training/train.py) imports the former Othello-specific trainer directly. Its `--resume` loads weights into a fresh training process. [Prediction verification](src/ai/runner/mod.rs) uses the default Othello registry. | Select the learner and verification contract from the artifact. Separate warm start from restoring a training run. |

## Module boundaries

Keep the existing [game contract](src/engine/game.rs), [per-game registration](src/ai/registry.rs) and [evaluator boundary](src/ai/evaluation.rs). No game ID checks belong in MCTS, batching or the optimizer. A game can keep only its built-in evaluators until it has an encoder.

| Owner | Responsibility |
| --- | --- |
| Rust game module under `src/games/<game>/` | Resolve its setup, export the effective rules and opening, describe relevant differences, produce features, map semantic choices to model outputs, decode seat utilities and supply optional training labels. Share setup logic between play, records and training. |
| Rust shared AI under `src/ai/` | Schedule tasks, validate contracts, bind models, search, record, batch and cache. Suspend search when a prediction is needed. |
| Python under `training/` | Own trainable modules, batched self-play inference, generations, data sampling, optimization, recovery and ONNX export. |
| TypeScript hosts | Collect choices, select authorized artifacts and run ONNX inside isolated workers. Keep matching and action semantics in Rust. |

### Interfaces

These are conceptual interfaces. The source defines the concrete types in [registry](src/ai/registry.rs), [scorer](src/ai/scorer.rs), [task](src/ai/task.rs) and [tensors](src/ai/tensors.rs).

```text
resolve(recipe, randomStreams)                  → resolvedSetup + provenance
open(resolvedSetup, sourceConfig)               → game
inspectArtifact(file)                           → manifest + verified weights
matches(requestConfig, modelConfig)             → boolean
bind(game, artifact)                            → evaluator + immutable identity
encode(game, branchPosition, draft)              → observation + action mapping
advance(search, optionalReply)                   → evaluationRequest | report
infer(model, batchOfObservations)                → predictions
decode(prediction, mapping, legalActions, actor)  → Evaluation
finishTrajectory(events, decisions, outcome)     → replay record + training labels
```

Use Rust types inside each game. Serialize only across process, storage and host boundaries. `resolve` uses the existing constructors, Cleg evaluator and game-owned start logic. The result accepted by `open` must also be sufficient to replay the game without a generator. If an existing constructor currently needs a TypeScript preprocessing step, move its rule-relevant part into the shared Rust path before exposing that recipe to training.

A game defines configuration equality by constructing its normalized model configuration. The [registry](src/ai/registry.rs) exposes a stable matching key with each neural evaluator. The [codec](src/ai/scorer.rs) checks the key again at binding. The browser uses the setup preview's key. The native runner binds each resolved game independently. Topology and static rule inputs are shared throughout the game. Dynamic features come from the queried position.

## Sampling a game

### Fixed inputs, generators and recorded starts

Represent a source as one of three choices. An existing concrete game config is a fixed input. A recipe samples a configuration from a declared distribution. A recorded start selects a path from the root of a saved game to a specified node. A position snapshot alone loses ko, castling, repetition and pending outcomes.

A training job contains a weighted list of sources for one game and one compatible training contract. The scheduler knows weights and task indices. Each game owns its recipe schema. A fixed grid, Cleg program, opening generator, random face selector, user piece program and sampled rule parameter can all be ingredients. Only games that use an ingredient need to understand it.

A Go source can generate different boards from a single program. The rule fields use Boards' zero-based seat indices and one-based stone IDs. Omitted fields are expanded by the Go constructor before comparison.

```json
{
  "kind": "generated",
  "game": "go",
  "board": {
    "kind": "cleg",
    "source": "rectB(randInt(7, 13), randInt(7, 13));",
    "sampling": "per-game"
  },
  "rules": {
    "seatCount": 2,
    "stones": ["#282929", "#f9f5e8"],
    "turns": [{"player": 0, "stones": [1]}, {"player": 1, "stones": [2]}],
    "stoneOwners": [[0], [1]],
    "komi": [0, 7.5],
    "koRule": "situational",
    "scoreRule": "area"
  }
}
```

This program samples width and height independently. I checked the source and rule fields with the existing Cleg evaluator and game constructor for seeds 0–255. They produced the same 49 distinct grids as the preset. A run wanting only squares must draw the side once. A fixed pool is useful for debugging or curriculum experiments. Declare the pool, weights and reuse policy in the run manifest. Never infer pool size from thread count.

### Randomness has several owners

| Stream | Draw and record |
| --- | --- |
| Source selection and setup | Choose a recipe and parameters. Draw the Cleg seed, any secondary construction seeds, opening and effective rule settings. Persist both provenance and the resulting setup. |
| Opening diversity | Optional policy or random opening moves play through the real engine and appear in the path. Mark them untrained unless a teacher generated targets. |
| In-game chance | Record each actual outcome ID in order, including consecutive outcomes within one ply. Validate it in the parent state on replay. Simulated chance inside search uses a separate stream. |
| Search and play | Separate search tie breaks, root exploration, budget choice and move sampling. Increasing visits must not consume the next actual chance draw. |
| Training | Separate weight initialization, minibatch sampling, augmentation and validation splits. Persist generator states or reproducible counters at generation boundaries. |

Use a versioned deterministic seed derivation from the run seed, split, immutable task index, stream name and draw or retry index. Include the decision index when relevant. Use unambiguous length-delimited inputs and record the algorithm version. Derive the 32-bit seed required by [Cleg](src/core/cleg/limits.rs) explicitly. Zero is valid. Repeated draws or repeated boards are possible. Do not silently force a uniform distribution over unique outcomes.

- **Interactive play.** Keep the [preview's sampled setup](src/web/setup/cleg-constructor.ts) through model checks and creation. Recompute the model list when the program or rules change. Drawing a new seed only rebuilds the board and its encoder inputs. Switching models keeps the same board. A newly created randomized game draws afresh.
- **Self-play.** Preassign game indices and source quotas. A worker takes the next task and finishes it even if other workers are quicker. A restarted task gets its original setup and model. Deduplicate output by run and task ID. Record completion order only as telemetry. Shuffle or commit by task ID for deterministic training splits.
- **Paired matches.** Resolve once per pair, check both models and replay the identical opening including its chance events. Swap evaluator assignments without changing seat-specific komi, pieces or turn order. Use fresh search streams. A shared chance variate can be used for comparable events, never copy an outcome that may be illegal on a diverged line. For multiplayer comparisons, schedule balanced seat rotations and record the opponent lineup.
- **Resource limits.** A generator needs no advance size declaration for the sparse network. If a particular model has a fixed input layout or the worker runs out of resources, report the failure with the source and seed. Never trim the graph or silently resample, since either changes the training distribution.

A configured move limit changes the game and its final score. A worker timeout or the runner's event guard interrupts a job. Never manufacture a draw or a scored terminal position from an interrupted job.

### What to persist

The resolved setup includes a game and rules revision, normalized rules, ordered vertex and option tables, topology and any relevant coordinates, opening, effective limits, and game-specific data such as claimable faces or Datalog programs. Use the existing game record where it suffices. Keep the recipe, source text, seed, generator version and referenced asset digests alongside it. A text-based Cleg board, for example, can depend on a font. The resolved graph remains usable even if the font changes.

Each raw record includes one concrete setup and its SHA-256 digest. [Replay](src/ai/runner/replay.rs) needs neither the original generator nor the teacher. A separate [recipe audit](src/ai/runner/regenerate.rs) checks regenerated setup, provenance and starting path. The feature cache stores each game's topology once.

Normalize defaults before computing keys. Preserve meaningful order, including the turn cycle, vertex IDs, option IDs and ordered selections. Sort only sets defined as unordered by the game. Use explicit numeric encodings and preserve 64-bit IDs across host boundaries. Version the serialization and digest algorithm. Use parser-derived program identities where available. Whitespace normalization cannot prove that two different programs implement equivalent rules.

## Model configuration and storage

A recipe tells the scheduler what to draw. A resolved setup tells Rust what happened. A model specification tells Rust and Python what the weights mean. A training run ties these together. A network trained on random rectangles should still work on a manually chosen rectangle it supports, without access to the training directory.

### The inference contract

Save the **expanded** specification with the model. Give the contract a version for each independently changing part. Rust owns the feature and action descriptors. Python reads those descriptors when constructing the training batches and copies them unchanged into the export. PyTorch owns the numerical implementation. Export the same inference path to ONNX. The Rust engine never reconstructs a model from layer weights.

| Field | Required detail |
| --- | --- |
| Game and encoder | Game ID, rules revision from [`Info.version`](src/engine/game.rs), registered encoder and its version. Increment the rules revision on semantic changes. Reordering input channels changes the encoder version even when every shape is unchanged. |
| Feature descriptor | Ordered vertex, edge, global, history and draft fields with arguments, widths, dtypes, indexing, units, normalization, missing-value handling and valid ranges. Include topology construction and coordinate conventions where used. |
| Policy and value | Action format, phase and option encodings, output heads, seat order, perspective and target definition. State how padding and unavailable actions are masked. Include any auxiliary heads retained at inference. |
| Network | Architecture and version, layer count, widths, aggregation, activation, normalization, tensor names, dtypes and shapes. Distinguish learned table limits from operational memory limits. |
| Game configurations | Store the configurations the model should match. Start with its training configurations. Include any explicitly accepted alternatives. Keep sampled boards, game counts and evaluation results in the run records. |

The [contract](src/ai/model.rs) has a format tag (`boards-model-v1`), game ID, `rulesRevision`, encoder ID, channel layout and accepted `gameConfigs`. The exporter adds a network descriptor with a versioned kind, width and any layer and auxiliary settings. The versioned encoder defines channel semantics. Run `boards-ai describe --config training/go.json` for the expanded Go contract. The deployment export stores this JSON in the `boards` metadata entry of a self-contained ONNX file.

The [binary pipe](src/ai/runner/python.rs) carries one batch at a time. The worker sends a length-prefixed JSON header with the contract, digest, device, runtime and protocol version. Each request starts with three little-endian 64-bit counts for boards B, vertices N and directed edges E. Each reply starts with the byte length. The [worker](training/serve.py) exposes the following packed arrays for graph models.

| Tensor | Type and shape | Meaning |
| --- | --- | --- |
| `sources`, `targets` | int64 [E] each | Directed endpoints after adding each board's starting vertex offset |
| `graph` | int64 [N] | Board index per vertex |
| `nodes`, `context` | float32 [N, vertex channels], [B, global channels] | Vertex and game features in descriptor order |
| `degree`, `sizes` | float32 [N, 1], [B, 1] | Number of incident edges per vertex and vertices per game |
| `sites`, `extras` | float32 [N], [B, extra slots] | Raw logits for sites, options and Finish |
| `values` | float32 [B, value channels] | Predicted terminal utility in [−1, 1] |

The [CNN](training/convolution.py) uses the same `nodes`, `context` and outputs. It replaces the five graph structure tensors with two inputs. S is the product of `grid.sideLens`, and d is its length. In the binary request E is zero, then the body holds slots, nodes, context and geometry, in that order.

| Tensor | Type and shape | Meaning |
| --- | --- | --- |
| `slots` | int64 [N] | For each vertex, its cell index plus the board index times S. Used for both scatter and gather. |
| `geometry` | float32 [B, S, 1 + connPxᵈ] | Channel zero indicates a real vertex. Optional edge channels use first-axis-fastest subpixel order. |

The static [grid map](src/ai/grid.rs) and [edge image](src/ai/grid/raster.rs) live with the game/model binding. Replays build them for the learner, which can differ from either player. A batch carries B copies of the relevant static arrays. The prediction cache compares the actual slot order and image alongside the ordinary feature data. The single-position browser and server API serializes these same arrays, with the cell count for reshaping. Both inference paths use the same trained convolutions.

Zero edges and zero global channels are valid for graph inputs. Every board has at least one vertex. The [training packer](training/batches.py) and [native packer](src/ai/tensors.rs) implement the same tensor contract. Ownership is a training-only output. The exported [inference wrapper](training/networks.py) omits it.

### Artifacts and lifetimes

Follow the [repository write boundary](Architecture.md#repository-layout-and-interfaces). Keep training data, scratch files, caches, checkpoints and exports under the repository root and out of Git. Reuse the ignored `checkpoints/` and `models/` directories. A run named `trial` uses these paths.

```text
checkpoints/<game>/trial/run.json     expanded settings, versions, sources, specification
checkpoints/<game>/trial/latest.json  pointer to the last complete generation
checkpoints/<game>/trial/data/        immutable games and derived feature shards
checkpoints/<game>/trial/g-000042/    dataset, training state, metrics, candidate, comparisons
models/<game>/<name>.onnx             installed, self-contained inference graph
```

- **Dataset.** Address each immutable shard by content. A dataset snapshot lists shards, rules and record versions, split assignments and teacher identities. A growing run references successive snapshots. Raw events and decision targets can outlive a particular feature layout. Encoded tensors are a rebuildable cache keyed by the record and encoder specification.
- **Run.** Save the expanded recipes and referenced inputs, code and dependency revisions, master seed and stream algorithm, model spec, search and exploration settings, target weighting, replay window, sampling, optimizer, learning schedule, validation suite and parent IDs. A run ID distinguishes even repeated experiments with identical settings.
- **Generation.** Pin the teacher for every task. Save the completed task IDs, shard digests, data window and sampling cursor, counters, random states, optimizer, schedule, precision state if used, raw weights and running average. Write new files first, flush and verify them, then atomically replace the pointer. After a crash, start from the last committed generation and reuse verified completed tasks for the same teacher and run. Reuse complete audited lines and ignore an incomplete tail. Keep everything referenced by a retained snapshot.
- **Promotion.** The SHA-256 of the complete exported file identifies that deployment. A PyTorch file and its ONNX export have distinct IDs. The [generation manifest](training/run_state.py) links both IDs and the comparison results. File aliases are outside the bytes. An active game or recorded comparison pins the ID. Installation into `models/` is explicit.

**Resume** restores the committed state and requires the same training contract, with a field-level diff on mismatch. Log operational changes such as worker count or a later stopping point. **Warm start** creates a new run using explicitly compatible weights and a fresh optimizer. **Retrain** creates a new run from selected datasets, verifies that their events and targets can be replayed or converted, and re-encodes them with the new contract. Report accepted and rejected counts and reasons before training. Fail on missing or incompatible required data. Never start fresh self-play as a side effect of a failed data lookup.

## Can this model play this game?

**Does the requested game configuration match any configuration saved with the model?** Each game supplies its normalized entry. [Rust](src/ai/model.rs) computes a key from the entry, game ID, rules revision, encoder and ordered layout. The same key serves browser and terminal discovery, server assignments, native self-play, comparison matches and training data import.

### Go matching

- Compare the parsed, normalized Cleg program with the tokens in the entry's `board.cleg`. Ignore the seed, generated vertices, edges, coordinates and size. The same program may change all of them on every draw.
- Compare [Go's rules](src/games/go/config.rs) after applying defaults. Include seat and stone counts, ownership, ordered turns and their color restrictions, pass and suicide settings, ko, scoring, komi, limits and starting position. Ignore stone paint and other display settings.

This follows [Goes’ weak equality](https://github.com/PratherConid/Goes/blob/515d8d00ff6efa280737ee9cd841b2baeb34ecd7/ai/src/game/game_config.cpp#L11-L60) with one deliberate difference. The first Go model requires equal numerical placement and ply limits. Goes ignores the ply limit and compares only which placement limits are finite. A ply limit can change when scoring happens. In [the budget experiment](#checks-against-the-implementations), a model configured for 3 placements gave identical budget inputs for 2 and 7 remaining. Relax a limit comparison when the encoder and training cover that variation.

For a model listing the random 7–13 program and the fixed 9×9 program, a 13×7 draw and an 8×9 draw both match. The fixed 9×9 preset also matches because it is listed. A different program such as `rectB(3*3, 9);` needs its own entry even if it produces the same graph. This is the trade-off for keeping matching simple. No graph recognition is needed.

[Go setup](src/games/go/web/setup.ts) stores the source and seed alongside the graph. [The Go encoder](src/games/go/neural.rs) treats an empty starting position independently of graph size. A graph without Cleg source matches by ordered adjacency only. Matching never runs the generator.

Each game chooses which fields matter. Chess can compare the board program, opening generator and move rules while ignoring the shuffle seed. Othello can compare its own settings without knowing anything about Cleg.

### Loading and running a model

The [metadata reader](src/ai/onnx.rs) checks interface names, types and dynamic dimensions. `boards-ai inspect MODEL.onnx` prints the [accepted configurations](training/Readme.md#run-the-native-tools-directly) and model identity. Training checks that this reader returns the same specification before starting promotion matches. ONNX Runtime loads the actual operators and parameters on first use. The sparse Go network builds variable-length buffers and has **no fixed vertex or edge count**. A [convolutional model](#convolutional-go-models) also requires an injective mapping into its saved grid. Report a failure to prepare inputs for that sample separately from a configuration mismatch. Keep evaluation statistics in training reports.

### Discovery and selection

In Goes the [online game manager](https://github.com/PratherConid/Goes/blob/515d8d00ff6efa280737ee9cd841b2baeb34ecd7/server/src/onlineGameManager.ts#L248-L255) draws the board seed at game start. Its [move request](https://github.com/PratherConid/Goes/blob/515d8d00ff6efa280737ee9cd841b2baeb34ecd7/server/src/onlineGameManager.ts#L369-L393) carries the configuration, moves, resignation timing and per-seat session, simulations and temperature. The [server](https://github.com/PratherConid/Goes/blob/515d8d00ff6efa280737ee9cd841b2baeb34ecd7/server/src/wsServer.ts#L137-L165) asks for moves through a [per-game process](https://github.com/PratherConid/Goes/blob/515d8d00ff6efa280737ee9cd841b2baeb34ecd7/server/src/engineManager.ts#L26-L41). A missing checkpoint can surface only when an engine turn arrives.

Boards checks assigned model IDs against the current configuration before play. Keep the [existing server queue](src/server/agents.ts). Each request identifies the game, revision, node, draft, assignment and model ID. Discard a stale reply after navigation, a changed assignment or a new move. Keep per-seat search settings separate from the model contract. Simulations and temperature can change without changing how observations are encoded.

Keep [browser weights in memory](Readme.md#using-a-neural-model). List server models by authorized IDs and safe metadata only. The server resolves its own game, validates the assignment and reads its installed file. Never accept a client-supplied filesystem path or upload weights for an online seat.

An explicit compatible selection wins. Automatic selection uses the sole matching model or defaults to the first built-in when the choice is ambiguous. The [picker](src/web/checkpoint-picker.ts) shows a mismatch and [engine controls](src/web/engine-fields.ts) require a choice for multiple matching files. After an online server restart, [the room](src/server/room.ts) retains a missing ID, shows the temporary substitute and records which turns used it. Training and matches fail on an unavailable requested model.

## The first Go network

**First contract.** Start with two alternating seats, two stone colors, one color per seat, an empty board, optional pass, area scoring, situational superko, no suicide, komi `[0, 7.5]` and no placement or game limit. Fix the other [standard settings](src/games/go/config.ts) after expansion. Start with 5×5 and 7×7 for correctness, then include 9×9. Each export lists the board programs it accepts. Train the wider rectangle example and add irregular Cleg families in separate measured steps. This scope limits the first training experiment only. Existing evaluators remain available for other rules.

### Input and computation

Use a sparse residual graph neural network as the first candidate. Try six layers of width 64. For each layer, combine a vertex's state, messages aggregated from neighbors, degree and a pooled board context. Define the aggregate of an empty neighborhood. Feed the update through a small residual block. Recompute context within each graph. Compare this baseline with a smaller network at equal wall time. A shared kernel can handle graphs of different sizes without encoding a global maximum board size into the weights.

| Lifetime | Information |
| --- | --- |
| Once per setup | Ordered vertices, adjacency in both directions for undirected edges, degrees, graph size, static rule inputs and output mapping. Ignore the camera and display colors. A later model may request graph distances, edge types or geometric features explicitly. |
| Once per position | Occupancy by color, group size and liberty count from [GoAlgoState](src/games/go/algo.rs), legal placement by color from [the rules](src/games/go/movement.rs), pass availability, actor, turn index, consecutive passes, captures and recent occupancy. Try two previous boards with availability flags. Passes consume history steps. |
| Once per draft | Current selection phase, ordered selection or site marker, option meanings, usable slots and the exact next-action mask. A partial choice does not advance the board history. |
| As rules expand | Encode ownership, protected and friendly relations, turn schedule, resignations, komi, scoring and ko rules, remaining global and seat budgets, and remaining plies wherever they can vary. Separate unlimited from zero and encode bounds without accidental saturation. |

[Rule channels](src/games/go/neural/rules.rs) include pass and suicide settings, ko, scoring, log komi, owners and turn relations. Finite counters have a remaining fraction and log limit. Large limits additionally use 18-bit limbs to distinguish the final unit. The two previous occupancies in `go-graph-v1` approximate history, including for forced-pass-only Go. A longer or recurrent observation remains an experiment. Exact legal masks and branch-specific superko stay in Rust.

### Policy follows the interaction

[Goes flattens placements](https://github.com/PratherConid/Goes/blob/515d8d00ff6efa280737ee9cd841b2baeb34ecd7/ai/Readme.md#policy-head-and-action-space) into `colorCount × vertexCount + 1` possibilities. Keep [Boards' action format](Architecture.md#serialized-actions). Predict one logit per vertex, one per option slot and one for Finish. Let the game map these to the legal list in the order returned by the current draft. Normalize over exactly that list. Padding, unoffered options and illegal placements receive no mass.

For 5×5 Go with two colors, vertices are 0–24, color slots 25–26 and Finish is 27. At the empty draft, Finish means pass when allowed. List each legal site once. With one legal color the site determines the move. With multiple legal colors, evaluate the chosen site as a prefix and offer only its legal colors. A forced completion needs no policy target.

In a three-color game, Finish becomes 28. In my first three-seat sample the first decision selected site 18. The next decision offered 25 and 26 and selected 26, meaning stone 2. Both examples refer to the same actor and board. The prior for the complete placement factors as `P(site 18) × P(stone 2 | site 18)`. This avoids enumerating combinations of selections, including long capture paths and variable-sized entangled groups.

### Values and auxiliary labels

Predict expected [terminal utilities](src/ai/evaluation.rs) in stable seat order, in `[−1, 1]`. A sole winner gets +1, tied leaders get 0, other seats get −1 and an all-draw outcome yields all zeros. The game can supply a smaller equivalent head, as [Othello](src/games/othello/ai/neural.rs) does with a two-seat scalar. Search backs up the vector and chooses for the actual actor. Do not negate after each action or assume a zero sum. A draft, a capture chain and a bonus turn can all keep the same actor.

Go supplies an optional auxiliary target with `2 × colorCount + 1` classes per vertex. Distinguish a stone of each color, empty territory of each color and neutral space. Derive it from the [terminal board and region calculation](src/games/go/regions.rs) once per game. The existing combined control map alone loses the stone versus territory distinction. Keep captures, komi and the ownership map available for score analysis. Mask this label for an unfinished board, including early resignation. Never expose final ownership as an input.

Goes [combines pairwise ranking with score margins](https://github.com/PratherConid/Goes/blob/515d8d00ff6efa280737ee9cd841b2baeb34ecd7/ai/Readme.md#search-utility). That rewards improving a losing score. Boards' current utility is based on winners. Test score or pairwise heads as separate experiments before changing search preferences, especially for games with shared wins.

### Inference and reuse

- Pack graphs as concatenated vertex and edge arrays with graph offsets. Offset neighbor indices within the batch. Pool, normalize and mask per sample. Translate logits back through that sample's action map. Keep durable vertex IDs separate from temporary tensor offsets. Bound outstanding requests by active game slots and packed batches by request count and bytes, including all vertices and edges. Group by model ID, contract and backend. Limit waiting time and support cancellation.
- Compare PyTorch and ONNX Runtime through native and browser search on the same fixtures. Start with a deterministic CPU reference and measure legal logits, seat values and optional heads within declared tolerances. Only completed batches cross the Python boundary.
- Cache **raw inference** by the immutable model and complete encoded input, including static graph identity, history inputs, global features, draft and any masks used by the network. Resolve hash collisions by equality. Apply legality, noise and search adjustments separately. A pointwise row cache does not work when a vertex depends on its neighbors.
- Reuse **search** only on the actual compatible game path, including chance outcomes, retained effects, selections and evaluator settings. A matching observation can share a prediction while requiring different search trees. Continue to defer graph search.

## A training generation

1. **Freeze a teacher.** Start with `score-atari` plus MCTS, then compare with self-play from the latest promoted network. Pin the evaluator, model ID if any, search configuration and target version for the entire game. A direct player such as `random-no-eye-fill` is a useful baseline. Its sampled move contains no search distribution.
2. **Collect complete paths.** Assign the scheduled tasks. Apply real actions, forced moves, recovery and chance through Rust. A self-play sample follows one path through Boards' game tree. Preserve the parent path for a branch start. Keep each prefix of a played decision that had a genuine choice. Automatic choices still matter to replay. They have no policy loss.
3. **Verify and commit.** Parse the recorded setup and replay events without drawing new randomness. Validate rows at each parent before applying the next event. After termination, verify the result and all seat utilities, compute optional labels and commit the shard. Quarantine an interrupted or invalid game with its task ID and error. A terminal initial position is valid and has no training decisions.
4. **Sample, train and validate.** Use a bounded window of accepted games with a recorded cap on optimizer samples per fresh example. Freeze the data snapshot for a generation. Select minibatches by sample IDs, reconstruct features in batched Rust replay or use the matching feature cache, optimize in Python and validate on held-out games. Save both live and averaged weights if averaging is enabled.
5. **Export and compare.** Validate the portable candidate against the reference predictions. Use the actual exported weights for matches. Commit the generation even if the candidate fails to replace the incumbent. Keep the last promoted export available to play.

### Record contract and replay checks

| Unit | Record |
| --- | --- |
| Game | Run, task, setup and split IDs, indexed streams, teacher assignments, opening path, ordered move and chance events, terminal result, seat utilities and optional labels. |
| Decision | Parent event index, ply, actor, actual ordered selection path through Finish, reason for playing, search mode, inherited and new visits, exploration and sampling settings. The event carries the structured move. |
| Policy example | Decision reference, draft prefix, selected next action, every legal ID with raw and adjusted child visits, training weight and target version. Preserve legal zero-visit entries. |
| Optional cache | Observation bytes and contract ID, reference logits or search diagnostics for specific experiments. These can be dropped and regenerated where the source is retained. |

Use the parent **event index**, since several outcomes can share one ply. Feed the recorded path through the game's draft API including implied choices and Finish. Require that it produces the structured move in the corresponding event. Check that each draft is a prefix of this path and that the selected action is the following step. Require one example per eligible prefix, with explicit exclusions for skipped rows. Verify actor, phase, complete legal set, visit accounting, positive total target mass and terminal labels.

**One move can have several paths.** [Dots and Boxes](src/games/dots/mod.rs) sorts the endpoints of an edge. [Search](src/ai/report.rs) combines visits for equivalent moves and keeps a representative path. In 12 games on a 3×3 grid with four square faces, 32 visits and seed 2301, 89 of 144 recorded first selections picked the higher endpoint. For example, path `7 → 6` produced edge `[6, 7]`. Reconstructing the selections by reading the saved edge in order would invalidate those correct examples. Train each prefix against the conditional visits on its recorded path. Aggregate equivalent paths when selecting a complete move.

In separate scratch copies the former TypeScript verifier rejected an unknown chance outcome, an illegal selected ID, an incorrect utility and a mask missing unvisited actions. It accepted changing the selected site from 1 to 2 while the move still played 1, substituting another legal draft, and duplicating a row. The [Rust regression test](src/ai/runner/tests.rs) rejects all seven mutations.

I tested the proposed path check in scratch code using the [existing move decoder](src/core/move.ts). I followed recorded selections, filled in steps with just one legal action, then compared the decoded move with the event. Across 120 self-play records covering all nine games in Boards, 21,556 examples formed 20,140 decision paths. All decoded correctly, including 89 Dots and Boxes paths and 134 [Quantum Go paths](src/games/quantum-go/input.rs) whose order differed from re-encoding the move. The check rejected all three altered records accepted above. The [new record](src/ai/runner/record.rs) saves the full path, even when policy rows are omitted.

### Quantum Go exposes a ply mismatch

I tested three configurations on 5×5 with three seats, sizes 1–3, same-color contact enabled, touch autocollapse disabled, opponents first, seed 82051, 96 visits and 32 games per configuration. These are separate from the 120 records above.

| Resolution and failure policy | Observed behavior |
| --- | --- |
| Owner chooses, restore | All 3,912 examples passed replay. |
| Random, retry | All 2,955 examples passed. The 777 chance events included chains of up to five outcomes. None created player policy targets. |
| Owner chooses, retry | All 32 games had a ply mismatch. It affected exactly the 656 owner-resolution examples out of 3,544. Actors and terminal values agreed. |

The [runner](src/ai/runner/targets.rs) records the [pending placement's internal ply](src/games/quantum-go/mod.rs). The [display](src/games/quantum-go/view.rs) deliberately subtracts one during a pending retryable placement, since the turn may be undone. The old TypeScript verifier compared the two. In game 0 at event index 3 the record says ply 3 and the view says 2. Adjusting only those 656 numbers in a scratch copy made the whole batch pass.

**Implemented fix.** [Rust replay](src/ai/runner/verify.rs) joins examples by parent event index and checks rule ply directly on the position. The display continues to count completed plies independently.

### Search effort and targets

The [runner](src/ai/runner/play.rs) budgets visits for a complete move, reuses the chosen subtree, adds training exploration and samples from complete candidates early in play. [Target generation](src/ai/runner/targets.rs) reads the children along the selected path. At the root it subtracts forced exploration from non-leading edges. Cheap decisions play through without examples. A selected action can have positive raw visits and zero adjusted visits.

A 16-visit budget does not give every prefix 16 visits. In the three-seat sample, the median sum of raw child visits was 17 at the root and 3 at the color choice. In Quantum Go it was 16, 2 and 1 at successive depths. Reused visits explain totals above budget. Later selections can have very little evidence. Log the distribution by phase. Test extra search at weakly sampled prefixes or downweight them before increasing the entire move budget.

Use the normalized adjusted visits over legal actions as the first policy target. Keep raw counts for ablations. Use terminal utility for each seat as the value target. Initially weight decisions equally within a sampled game, divide each decision's policy weight across its trained prefixes and average the value loss across those prefixes and seats. This prevents a three-click move from receiving three times the weight of a one-click move. Average auxiliary losses over real vertices only.

Start with masked policy cross-entropy plus value mean squared error. Compare against adding `0.2 × ownership cross-entropy` in Go. Treat that coefficient as a hypothesis. Report each loss separately by game family, size and phase. Test surprise weighting, cheaper searches, policy-only openings, resignation and alternative value targets one at a time. Preserve the exact policy used for sampling separately from the target used for learning.

### What a game quota buys

I generated and replayed **400 Go games** with the current release runner and one game worker. I used [standard Go](src/games/go/config.ts), `score-atari` and 40 setups per family per schedule. For index `j = 0…39` I resolved the board with Cleg seed `j + 1` and ran one game per schedule with runner seed `3091 + 991 × j`. Each pair used the same setup. Full search used 600 visits per decision. Mixed search used 100 visits with probability 0.75 and otherwise 600, retaining examples from full decisions only. The lines can diverge.

| Board family | Distinct boards | Rows per game, full / mixed | Seconds per game, full / mixed | Rows per second, full / mixed |
| --- | ---: | ---: | ---: | ---: |
| 9×9 | 1 | 113 / 32 | 0.93 / 0.36 | 121 / 87 |
| [Random rectangles](public/board_presets/rect_7_7_to_13_13.cleg) | 25 | 154 / 43 | 1.56 / 0.60 | 99 / 71 |
| 13×13 | 1 | 268 / 77 | 3.85 / 1.50 | 70 / 52 |
| [Two linked layers](public/board_presets/randConnBishopOrtho_rect_13_13_0.1.cleg) | 40 | 594 / 148 | 17.15 / 5.98 | 35 / 25 |
| 19×19 | 1 | 623 / 161 | 19.07 / 6.86 | 33 / 24 |

All 400 games ended by passes. The original replay checks passed for all 88,515 examples. Times use the runner's elapsed seconds, excluding the separate replay. The raw JSONL took about 124 MB including configs, events and targets, before any neural feature tables. These are local CPU measurements using a heuristic teacher. They do not establish the speed or strength of a trained network.

The two largest families contributed 48,674 of 70,062 full-search rows, about 69%, from 40% of the games. Cheap search completed more games per second in every family and yielded fewer retained rows per second in every family. More independent games may still help learning. Measure both and compare strength per training hour.

**Sampling policy.** Specify game quotas and desired training weights separately. Sample a family first, a game within it, then a decision and its prefixes. Track requested and realized games, unique boards, rows, sample weights, visits, rejections, bytes and elapsed time by family. Stream indexed shards. Avoid storing a full graph per example or loading the entire corpus into memory.

### Validation and promotion

Use distinct tests for new trajectories on familiar boards, new boards from familiar generators, and new families. Group every prefix, branch from a shared start, augmentation and comparison pair with its source. For board generalization, hold out resolved topologies as well as seeds. A fixed 9×9 run can measure generalization to new games only. Preserve the split across generations.

Give a game a way to group known equivalent boards for splitting. For example, ordinary Go can group 7×13 and 13×7 even though their ordered graph digests differ. Label the extent of the check when arbitrary graph equivalence is unknown. Apply symmetry augmentation only through game-provided transformations of the whole example, including histories, rules, seat labels, selections, legal IDs and targets.

Run reversed pairs against the incumbent, `score-atari` and a simple baseline such as `random-no-eye-fill`. Compare the same visit count for search quality and the same elapsed budget for practical strength. Disable training noise. Report per-family results, seat bias, paired uncertainty, decision latency, memory and inference throughput. Use [the existing Othello experiments](training/Experiments.md) as the reporting pattern. Predeclare opponents, acceptable regressions and promotion criteria. Keep a final holdout separate from data used to select candidates. A lower validation loss alone does not warrant promotion.

## Extending to other games

A shared scheduler, record format, numerical backend and model catalog can serve all current games. We can train separate models and reuse layers without assuming that a vertex, edge, value or symmetry has the same meaning in every game.

| Game | Game-specific setup and features | Contract test |
| --- | --- | --- |
| [Othello](src/games/othello/ai/neural.rs) | Dimensions, disc mobility, corners and phase. Keep the current pointwise network as the simplest backend. | Forced pass, terminal 2×2, changing board size and inline versus batched inference. |
| [Generalized Go](src/games/go/) | Color-specific legality, ownership, turn relations, budgets, rule history. | Two different histories with equal recent observations, a color choice and several owners of one color. |
| [Quantum Go](src/games/quantum-go/) | Group membership, ordered draft, configured group sizes, touch and collapse settings, pending resolver and failure policy. | Distinguish a player choosing an outcome from chance. Replay several collapses in one ply, a restored board and a retry. Record recovery passes separately from searched choices. |
| [Chess](src/games/chess/) | Resolved pieces and rights, forward geometry, Datalog semantics, royal safety and draw settings. | Random opening, changed rules with identical piece letters, promotion choice and already checkmated start. |
| [Amazons](src/games/amazons/) | Move programs, pieces, blocked vertices and the temporary board after moving. | A legal shot through the vacated source after selecting the destination. |
| [Checkers](src/games/checkers/) | Rules for movement, compulsory capture, promotion and the in-progress jump path. | A multi-jump with a forced step between decisions. |
| [Dots and Boxes](src/games/dots/) | Resolved face boundaries, claimed edges and face ownership. | Same graph with a different face list, either endpoint order and scoring that grants another turn. |
| [Hex](src/games/hex/) | Dimensions, goal boundaries, swap option and current seat-to-color assignment. | After a swap the color-to-goal relation stays fixed while each seat plays the other color. |
| [Gomoku](src/games/gomoku/) | Board geometry and winning line length. | Same occupancy and size with two different win thresholds. |

Stochastic perfect-information games fit this design. Represent a chance node with the game's legal outcome distribution, sample in search, and train on actual played outcomes. A chance draw never creates a player policy row. Hidden information and simultaneous decisions need explicit observation and decision contracts before this architecture can support them safely. Do not train on private state unavailable to the acting seat.

## Verification and remaining work

| Area | Evidence |
| --- | --- |
| Search and deployment | [Engine tests](test/engine.test.ts) compare native and WebAssembly requests. [Worker tests](test/ai.test.ts) exercise model identity, cancellation and tree reuse. [Online tests](test/ai-online.test.ts) cover missing models, changed file contents and stale replies. [Edge smoke](test/browser/ai.mjs) selects files and changes models. Hardware WebGPU and standalone WebAssembly both played and analyzed generated boards with the same trained Go file. |
| Setup and records | [Tests](src/ai/runner/tests.rs) cover indexed setup sharing, generation drift and corrupted examples. The end-to-end check audited 64 games and 10,235 rows across nine games. Ten extracted game files loaded through the application. |
| Training | [Integration tests](training/test_training.py) check mixed sizes, isolated vertices, permutation equivariance, masking, interrupted collection, deterministic optimizer restore, real export and failure on missing training data. A three-seat Go CUDA run exercised multiple colors, placement budgets and conditional targets. Its exported network completed 12 PyTorch and 12 ONNX self-play replays. |
| Measurements | [Experiments](training/Experiments.md) covers batch sizes, numerical agreement, the Go training protocol and comparisons. Keep combined AI parallelism on this laptop [below 16](Architecture.md#contract-checks). |

Neural codecs currently cover Go and Othello. The other seven games can generate and replay searched trajectories. New neural support needs a game-owned encoder and decoder. A new network family also needs a PyTorch module and export tests. Automatic promotion currently uses two-seat comparisons. Topology splits recognize transposed rectangles and otherwise use ordered adjacency. Longer histories, symmetry augmentation beyond Go grid orientations and parallel tree search remain separate experiments. Graph search stays deferred.
