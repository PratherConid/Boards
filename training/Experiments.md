# Self-play experiments

## Generalized Go

### Protocol

The comparison below uses the same terminal utility and legal masks for every player. Each pair starts from one resolved board and a common four-ply opening. Each player gets each seat once. A draw scores half a point. Report the standard error across the independent **pair averages**. A result for these budgets and boards does not establish a human rating.

The following choices were fixed before the main run.

- Use run seed `431027`, standard two-seat area Go and the rules in [go.json](go.json). Each generation schedules 168 games from that file and 84 on `rectB(9, 9);`. Draw Cleg seeds per game. Use 160 visits for full decisions and 24 visits with probability 0.25 for cheap decisions. Start with Score and atari. Only a promoted network can replace that teacher.
- Use a six-block graph network of width 64 with an ownership loss weight of 0.2. Start AdamW at 0.002, multiply the learning rate by 0.92 per generation, and export the exponential average with decay 0.985. Train for at most 1,200 steps of 32 decisions and at most three optimizer examples per fresh training row. Use a 756-game window, equal family weights and a 15% game split.
- Gate each candidate at 64 visits over 30 pairs per opponent. Subtract half a paired standard error from its score before checking the thresholds. Require 53% against Score and atari, 55% against Random no-eye-fill and 51.5% against the incumbent if present. The thresholds guide selection. They do not guarantee statistical significance.
- Compare the first generation with two offline retrainings on its identical games and split. Use three blocks of width 32 for the smaller network. Keep width 64 and six blocks for the other comparison and remove only the ownership loss and head. Use both equal visits and equal per-move time.
- List `rectB(5,5);`, `rectB(7,7);`, `rectB(8,8);`, `triB(9);`, `torusB(7,7);` and [the wider generator](../public/board_presets/rect_7_7_to_13_13.cleg) as explicit alternatives. Reserve 8×8, triangles and tori for the final evaluation. Use seed `840119` and report each family separately. These games never decide promotion.

### Five generations of self-play

The run played 1,260 games with 86,570 plies, 10,923,800 new visits and 64,369 policy rows. Generation one used the built-in teacher. Each later generation used its predecessor's PyTorch export. Two native workers each kept four games in flight on CPU. The last four generations evaluated 7,662,087 positions with 1,170,576 PyTorch forwards, an average batch of 6.55. The prediction cache served another 267,598 requests.

| Generation | Teacher | Policy rows | Self-play seconds | Optimizer rows | Training seconds | Mean inference batch | ONNX SHA-256 prefix |
| ---: | --- | ---: | ---: | ---: | ---: | ---: | --- |
| 1 | Score and atari | 15,162 | 11.35 | 38,400 | 26.90 | — | `661e7e77` |
| 2 | 1 | 12,501 | 604.24 | 31,548 | 24.32 | 6.32 | `d6d8b96e` |
| 3 | 2 | 12,566 | 606.31 | 32,193 | 21.95 | 6.63 | `1252aaab` |
| 4 | 3 | 12,265 | 591.65 | 31,560 | 23.62 | 6.76 | `9963e155` |
| 5 | 4 | 11,875 | 541.66 | 29,751 | 20.82 | 6.49 | `1c3a4a11` |

Self-play seconds exclude process startup. Training seconds cover the optimization loop. Verification, validation, export and comparisons took additional time. The run resumed from the first committed generation. Its replay window reached 756 games in generation three. The sample cap reduced the number of optimizer steps from generation two onwards.

Every candidate passed its promotion comparisons. The table gives wins out of 60 games per cell with no draws. Each comparison used the exported ONNX weights. The opening pairs were reused across generations. Treat these as selection results.

| Candidate | Score and atari | Random no-eye-fill | Previous incumbent | Paired SE against incumbent |
| ---: | ---: | ---: | ---: | ---: |
| 1 | 53 | 59 | — | — |
| 2 | 59 | 60 | 53 | 3.93% |
| 3 | 59 | 60 | 46 | 5.22% |
| 4 | 60 | 60 | 49 | 4.47% |
| 5 | 60 | 60 | 48 | 5.14% |

### Network size and the ownership target

Both offline runs used the first generation's [dataset snapshot](Readme.md#continue-initialize-or-reuse-data). All three training traces matched over 38,400 sampled decisions. Validation covered the same 2,129 examples. Each challenger played the six-block, width-64 reference with ownership. Both budgets used the same 30 opening pairs, seed 431027. The runner replayed the records and checked the generated setups and paired openings.

| Challenger | Policy loss | Value MSE | Score at 64 visits ± paired SE | Score at 8 ms ± paired SE | Median new visits at 8 ms, challenger / reference |
| --- | ---: | ---: | ---: | ---: | ---: |
| Width 32, three blocks | 2.8271 | 0.5637 | 55.0% ± 6.93% | 65.0% ± 5.95% | 16 / 6 |
| Width 64, six blocks, no ownership head | 2.8255 | 0.5637 | 40.0% ± 6.06% | 48.3% ± 6.56% | 6 / 6 |
| Reference | 2.8227 | 0.5647 | — | — | — |

For the time limit, each of two CPU workers played one game at a time. Search finishes the current visit, so the median observed times were 8.22 ms and 8.61 ms in the small-versus-reference comparison. The smaller model spent 8.60 seconds in optimization and the reference spent 26.90. This one short run favors the smaller model for fast play. The ownership comparison remains inconclusive. Longer training and different board families can change these results.

### Independent Go comparisons

Generation five was fixed before these matches. At 64 visits it won 118 of 120 against Score and atari. At 8 ms it won 106 of 120. The torus was the hardest case. All three families were listed as accepted programs and excluded from training and promotion. The neural player won all 120 games against the direct Random no-eye-fill baseline at 64 visits. Each family had 20 independent reversed pairs.

| Family | Wins against Score and atari at 64 visits | Score ± paired SE | Wins at 8 ms | Score ± paired SE |
| --- | ---: | ---: | ---: | ---: |
| 8×8 | 40 / 40 | 100% ± 0% | 39 / 40 | 97.5% ± 2.5% |
| Triangle, side 9 | 40 / 40 | 100% ± 0% | 40 / 40 | 100% ± 0% |
| 7×7 torus | 38 / 40 | 95.0% ± 5.0% | 27 / 40 | 67.5% ± 6.56% |
| Combined | 118 / 120 | 98.3% ± 1.67% | 106 / 120 | 88.3% ± 3.00% |

A zero sample standard error means every observed pair had the same score. There is still uncertainty about future games. At 8 ms the median numbers of completed visits were 7 for the network and 1,006 for the built-in evaluator. Generation five scored 81.7% in the first seat and 95.0% in the second. At equal visits each seat scored 98.3%.

In a separate test on [random 7–13 rectangles](../public/board_presets/rect_7_7_to_13_13.cleg), the same network won 59/60 at 64 visits and 51/60 at 8 ms against Score and atari. The seed was 910271 with four opening plies. This generator can produce familiar grids, including 7×7 and 9×9. The model's explicit list of alternative programs controls eligibility. It makes no guarantee about playing strength.

### Does batching change throughput?

I ran a pilot with a three-block, width-32 Go model on the 5–7 rectangle generator before adding the static rule channels. Each row has 48 indexed games, seed 16446 and 96 visits per move. Each native search worker advanced one or three independent games. Each neural service used one thread for numerical work. The cache budget was 64 MiB except where marked. Rates divide visits by playing seconds and exclude model startup. These are individual runs on one laptop.

| Backend and settings | Workers × games each | Batch limit | Mean batch | Forwards | Visits/s |
| --- | ---: | ---: | ---: | ---: | ---: |
| PyTorch CPU | 1 × 1 | 1 | 1.00 | 201,224 | 2,207 |
| PyTorch CPU | 3 × 3 | 1 | 1.00 | 201,235 | 2,367 |
| PyTorch CPU | 3 × 3 | 9 | 6.88 | 29,266 | 9,281 |
| PyTorch CPU, 250 µs wait | 3 × 3 | 9 | 7.86 | 25,605 | 2,549 |
| PyTorch CPU, cache disabled | 3 × 3 | 9 | 5.76 | 35,322 | 8,306 |
| PyTorch CUDA | 3 × 3 | 9 | 6.99 | 28,061 | 4,390 |
| ONNX Runtime CPU | 1 × 1 | 1 | 1.00 | 194,577 | 4,501 |
| ONNX Runtime CPU | 3 × 3 | 9 | 6.71 | 28,967 | 8,857 |

With the same nine pending games, batching improved CPU PyTorch throughput by **3.92×**. Deliberately waiting increased average batch size but hurt throughput. The default takes ready requests immediately. CPU PyTorch 2.15 outperformed CUDA PyTorch 2.14.1 on an RTX 4060 for this small workload. Training and larger models need separate measurements.

All five PyTorch CPU settings reproduced the same 48 indexed games. Both ONNX CPU settings also agreed with each other. On 2,186 recorded positions with 81,697 vertices the largest absolute PyTorch versus ONNX differences were `9.54e-7` for vertex logits, `7.15e-7` for extra logits and `3.65e-7` for values. Even so, just 23 of 48 games had identical moves across runtimes and 39 had the same outcome. Replay uses the saved events.

### Six-block throughput and export checks

I repeated the test with the first six-block, width-64 model, seed 88672 and 64 visits. Two workers each kept four games in flight. The small schedule used 36 games from the training programs and the wider one used 24 on random 7–13 rectangles. Each recorded game passed replay and the recipe audit. Each row gives measured visits per playing second. Model startup is excluded.

| Runtime | Batch limit | Small schedule | 7–13 rectangles |
| --- | ---: | ---: | ---: |
| PyTorch CPU | 1 | 1,316 | — |
| PyTorch CPU | 8 | 3,200 | 2,252 |
| PyTorch CUDA | 8 | 1,937 | 2,274 |
| ONNX Runtime CPU | 8 | 1,677 | 859 |

The two CPU PyTorch schedules on small boards produced identical records by index. The batch limit of eight reduced actual forwards from 164,082 to 31,621. The small difference between GPU and CPU on larger boards is within plausible run-to-run variation. Backend comparisons cover the same indexed boards but can involve different search paths.

I then evaluated the **fifth** network on 5,879 observations from those CPU records, spanning 492,101 vertices. Inputs were packed in groups of up to 17. The table shows maximum absolute differences against the CPU ONNX export.

| Reference | Site logit | Extra logit | Seat utility |
| --- | ---: | ---: | ---: |
| PyTorch CPU | 8.59e−6 | 1.20e−6 | 1.36e−6 |
| PyTorch CUDA | 1.01e−5 | 1.91e−6 | 1.32e−6 |

## Reproducing a training run

I ran the [Go starter configuration](go-run.json) as documented, resumed it for a second generation, and trained a separate learner from the first generation’s dataset snapshot using `--retrain`. The offline run scheduled no self-play. On the same CPU and software versions, the game index, split assignments, sampling trace and validation metrics matched the original first generation. Both `candidate.pt` and `candidate.onnx` were byte-for-byte identical. A separate Othello configuration rejected a Go snapshot at the first record and scheduled no replacement games. Reproduction across devices or library versions is a different question.

## Training on generated graphs

For the larger CUDA run, use the [three Cleg presets](Readme.md#train-on-cleg-presets) in that order with seed 779057. Each generation plays 30 games per family. Add the fixed 9×9, 13×13 and 19×19 constructors as explicit alternatives for evaluation. Initialize the learner from the small three-block network above. Score and atari supplies the first generation of games. Later games use the promoted PyTorch weights.

- Use 64 visits with a 25% chance of a 12-visit decision. Use two workers, four games per worker and a batch limit of eight.
- Hold out 15% of topology groups and keep their assignments across generations. Train on a moving window of 180 games, with equal family weights, 1,200 updates of 16 decisions, an initial learning rate of 0.001, decay 0.9, weight averaging 0.985, ownership coefficient 0.2 and 768 MiB of feature cache.
- Use four opening plies and 12 reversed pairs per opponent at 32 visits. The threshold after subtracting half a paired standard error is 55% against both built-ins and 51% against the incumbent. These small comparisons select a model for independent testing.

The first 90 games had 79 topology groups, including 19 rectangle shapes up to transposition. All 30 two-layer boards had 338 vertices and 616 edges. Their ordered adjacency lists were all distinct. All 30 decorated boards had 219 vertices, with 384 to 396 edges. This is why both batching and caching have to preserve the actual adjacency of each input.

### Five generations on three Cleg programs

The run played 450 games with 157,852 plies, 8,050,244 visits and 118,130 policy rows. Across all generations, 279 topology groups were used for training and 49 for validation. The two sets were disjoint even after games left the replay window. The groups covered 28 ordinary rectangle shapes, 150 decorated rectangles and 150 two-layer graphs. This split protects validation data within this run. Some ordinary grids can also occur in the earlier warm-start data.

CUDA self-play across generations two through five processed 6,283,944 positions in 882,986 PyTorch forward calls, averaging 7.12 per call. Another 57,273 requests hit the prediction cache. Collection times exclude verification, training and matches.

| Generation | Teacher | Policy rows | Collection seconds | Mean batch | Wins vs Score and atari | Wins vs Random no-eye-fill | Wins vs incumbent | Promoted |
| ---: | --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |
| 1 | Score and atari | 24,887 | 22.5 | — | 22 | 23 | — | Yes |
| 2 | 1 | 22,666 | 488.2 | 7.07 | 22 | 24 | 9 | No |
| 3 | 1 | 22,306 | 457.2 | 7.28 | 20 | 23 | 10 | No |
| 4 | 1 | 23,822 | 500.5 | 6.90 | 21 | 24 | 15 | Yes |
| 5 | 4 | 24,449 | 504.4 | 7.24 | 20 | 24 | 17 | Yes |

Each score counts wins in 24 games. The selection criterion compares against the active teacher even when a more recent candidate is available. For example, generation three played against generation one. The fifth generation (ONNX prefix `8d9ad480`) was frozen for independent tests.

### Independent graph comparisons

The exported player faced Score and atari with four opening plies and six reversed pairs per family. Each cell gives wins in 12 games. Fixed boards used seed 419071 and generated boards used 419079. The runner replayed all 216 games and checked that each opening and resolved setup was identical across budgets. The second column compares the edge sets of the six test boards against all 450 earlier games, including validation games. A new seed does not guarantee a new graph.

| Board | Previously seen | 32 visits | 8 ms | 40 ms |
| --- | ---: | ---: | ---: | ---: |
| 9×9 | 6 | 11 | 9 | 9 |
| 13×13 | 6 | 12 | 6 | 11 |
| 19×19 | 0 | 11 | 6 | 10 |
| Random rectangle | 6 | 10 | 10 | 11 |
| Decorated rectangle | 0 | 12 | 11 | 10 |
| Two layers with random links | 0 | 10 | 7 | 12 |

| Test set | 32 visits ± paired SE | 8 ms ± paired SE | 40 ms ± paired SE |
| --- | ---: | ---: | ---: |
| Fixed boards | 94.44% ± 3.81% | 58.33% ± 6.06% | 83.33% ± 5.72% |
| Generated boards | 88.89% ± 5.04% | 77.78% ± 6.03% | 91.67% ± 4.52% |

At 8 ms the neural player completed a median of five visits in both sets. The built-in completed 331 and 332. The first seat won only five of 18 games when played by the network on fixed boards, compared with 16 in the second seat. At 40 ms the network completed 24 and 29 visits. The per-family counts are small and the budgets reuse openings. Treat these as preliminary results for one machine.

### Inference on mixed larger boards

Self-play with the frozen graph model used 24 games, seed 419083, 32 visits per move, a 64 MiB prediction cache and two workers with four simultaneous games each. Every backend used the same indexed board draws. Rust verified all records against the generators.

| Backend | Batch limit | Mean batch | Forwards | Visits/s | Median decision time |
| --- | ---: | ---: | ---: | ---: | ---: |
| PyTorch CPU | 1 | 1.00 | 252,640 | 1,510 | 161 ms |
| PyTorch CPU | 8 | 6.08 | 41,566 | 2,935 | 78 ms |
| PyTorch CUDA | 8 | 5.91 | 42,276 | 2,837 | 72 ms |
| ONNX Runtime CPU | 8 | 5.65 | 44,200 | 1,137 | 203 ms |

The two CPU PyTorch runs reproduced all 24 game records with a **1.94× throughput increase** from batching. The CUDA run agreed on 21 outcomes with CPU PyTorch and ONNX agreed on 22. In a separate numerical check, both backends evaluated the same 7,973 observations, covering 2,075,954 vertices. Maximum absolute differences against the CPU ONNX export were 8.59e−6 for CPU PyTorch and 2.70e−5 for CUDA. Small prediction differences can change sampled decisions and subsequent search paths.

The same ONNX file also played and analyzed positions in Edge on fixed 19×19, a generated 338-vertex two-layer board and a decorated 219-vertex board. With WebGPU disabled, it played and analyzed a random 156-vertex rectangle. A fixed 10×10 constructor was ineligible even though the rectangle generator can produce that size.

## Multiplayer Go and deployment

A separate CUDA test used a 4×4 board, three seats in order 0, 2, 1, color choices `[1,2]`, `[1,3]`, `[2,3]`, per-player and global placement limits and a 65-ply cap. Score and atari produced 1,080 rows from 32 games, including 245 decisions after selecting a site. Automatic promotion was off. A new 12-game self-play test of the trained PyTorch weights produced 504 rows including 135 color decisions. Another 12 games with the ONNX export produced 527 rows including 127 color decisions. Rust verified both sets of records and all three seats appeared in each. This checks action mapping and replay, with no strength claim for this small model.

The fifth generation of the two-seat CPU run (ONNX prefix `1c3a4a11`) played and analyzed generated positions in an Edge worker. One test disabled WebGPU and used WebAssembly on 132 vertices. A second used a hardware WebGPU adapter on 143 vertices. The GPU queue received 288 submissions during the 16-visit analysis. This measures use of the GPU, without assuming that every operator ran on it. Both the terminal and server evaluated four decisions each for two-seat Go, three-seat Go and Othello. They took turns choosing which move to play. Changing the komi made the original Go model ineligible.

## Browser inference

I measured the laptop's headless Edge worker using the three-block, width-32 Go export `8d9ad480`. The interval starts when the page posts the search to the worker and ends when the reply arrives. The first move includes rules, runtime and model initialization. Each of the next four requests analyzes the position after that move and adds 96 visits to the existing tree. Timings exclude UI rendering. The worker stayed alive throughout each row.

| Board | ONNX Runtime Web | First move | Median warm search | Range of four warm searches |
| --- | --- | ---: | ---: | ---: |
| 9×9 | WebAssembly | 544 ms | 51.5 ms | 49–53 ms |
| 9×9 | WebGPU | 2,048 ms | 1,014 ms | 824–1,172 ms |
| 19×19 | WebAssembly | 679 ms | 169.5 ms | 129–170 ms |
| 19×19 | WebGPU | 2,260 ms | 970.5 ms | 928–1,223 ms |

Interactive search sends one position per inference call. On this workload WebAssembly was faster, so the browser uses it by default. With [WebGPU enabled](../Readme.md#using-a-neural-model), I observed 5,670 GPU queue submissions across the four warm searches on 9×9 and 5,160 on 19×19. A separate test made the GPU adapter unavailable and verified that the browser still completed all five searches on CPU. Device, network size and operator support can change these results.

## PyTorch Othello

An initial smoke test used Mobility as its teacher and 32 games per generation. After two generations it passed short promotion tests against Mobility and Corner control. Against the stronger Position and mobility evaluator it scored 42.92% ± 4.16% at 64 visits (50 wins, 67 losses, 3 draws) and 6.67% ± 2.44% at 8 ms (7 wins, 111 losses, 2 draws). Each comparison used 60 pairs split equally between 6×6 and 8×8, four opening plies and seed 321131. At 8 ms the median was 59 visits for the exported model and 2,493 for the built-in evaluator. These results motivated a stronger teacher and a more demanding comparison for the [Othello example](othello-run.json).

### Five-generation Othello run

The [example configuration](othello-run.json) was tested with two workers, four games per worker and a batch limit of eight. Each generation played 384 games equally divided between 6×6, 8×8 and 8×10, for 1,920 games and 76,469 recorded policy rows. The first teacher was Position and mobility. The 64-visit gate used 36 pairs per opponent, with thresholds of 55% against the built-in evaluator and 51% against the incumbent after subtracting half a paired standard error.

| Candidate | Position and mobility | Incumbent | Adjusted against incumbent | Promoted |
| --- | ---: | ---: | ---: | --- |
| 1 | 70.8% | — | — | Yes |
| 2 | 80.6% | 61.1% | 58.7% | Yes |
| 3 | 75.0% | 52.8% | 50.6% | No |
| 4 | 79.9% | 53.5% | 51.4% | Yes |
| 5 | 80.6% | 48.6% | 45.9% | No |

After generation three failed to qualify, generation four used generation two's weights for self-play. Generation five kept generation four as the incumbent. The following independent test used that incumbent (ONNX hash prefix `bd104e70`), Position and mobility, seed 913007 and six opening plies. The 40 ms sample used the first 60 of the 120 opening pairs.

| Limit | Wins | Losses | Draws | Score ± paired SE | 6×6 | 8×8 | 8×10 | Median new visits, network / built-in |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 96 visits | 200 | 35 | 5 | 84.38% ± 2.20% | 73.13% | 88.13% | 91.88% | 96 / 96 |
| 8 ms | 65 | 162 | 13 | 29.79% ± 2.83% | 28.13% | 20.00% | 41.25% | 54 / 2,162 |
| 40 ms | 61 | 53 | 6 | 53.33% ± 3.96% | 40.00% | 57.50% | 62.50% | 314 / 9,106 |

The network was stronger at equal visits. The built-in performed substantially better at 8 ms. At 40 ms this sample cannot distinguish the two reliably. These times include the native runner's pipe to CPU ONNX Runtime. The browser and Node hosts call ONNX Runtime Web inside their workers, so measure those separately before choosing interactive time controls.

## Earlier Othello measurements

These results describe the earlier Rust network and JSON file format at the starting revision. The new [training guide](Readme.md) covers training and deploying the PyTorch version.

Generation D is the reference checkpoint. It is a small CPU policy and value network trained on Boards self-play. All scores below count half a point for a draw. Each pair uses a common random opening and reverses player assignments. Standard errors are computed over pair scores. These measurements describe this engine and these boards on one laptop. They do not estimate a human rating.

### Exploration

The comparison used three exploration settings for the same checkpoint. The original multiplier on the PUCT bonus was 1.5. The narrower comparison used 0.75. The selected adaptive version starts at 1.5, then scales it using the variation of the values backed up to that decision node. Each row reports the first setting’s score against the second.

| Comparison | Limit | Games | Score | Paired SE |
| --- | ---: | ---: | ---: | ---: |
| Adaptive vs original | 96 visits | 3,000 | 57.98% | 0.72% |
| Adaptive vs original | 512 visits | 1,800 | 51.47% | 0.91% |
| Adaptive vs original | 10 ms | 1,200 | 51.83% | 1.05% |
| Adaptive vs original | 40 ms | 600 | 51.17% | 1.33% |
| Narrow vs original | 96 visits | 3,000 | 56.05% | 0.75% |
| Narrow vs original | 512 visits | 1,800 | 48.56% | 0.96% |
| Narrow vs original | 10 ms | 1,200 | 46.58% | 1.17% |
| Adaptive vs narrow | 96 visits | 3,000 | 48.98% | 0.74% |
| Adaptive vs narrow | 512 visits | 1,800 | 54.61% | 0.92% |

The largest improvement over the original was at the default budget. Always narrowing exploration also worked at 96 visits but lost ground with more search time. The adaptive setting beat the narrower setting at 512 visits. The higher-budget comparisons against the original are inconclusive individually. The change is limited to neural search.

The [search code](../src/ai/tree.rs) tracks the sum of squared deviations `M2` in the acting seat’s value. For `n > 1` visits it estimates `s = sqrt((M2 + 2 × 0.4²) / (n + 1))`. The exploration multiplier becomes `1.5 × (0.15 + 0.85 × s / 0.4)`. The prior and scale are inspired by [KataGo's exploration settings](https://github.com/lightvector/KataGo/blob/d91ea855110dae533f0aada947b2b7d78cc8a4e1/cpp/search/searchparams.cpp#L328). The small-sample estimate includes two prior observations.

These development comparisons used separate experimental builds with identical model weights, six opening plies, sizes `6,8,8x10` and two game workers. The adaptive versus original fixed-visit runs used seed 6535193, adaptive versus narrow used 7165467 and the rest used 1023579.

### Default play budget

At 96 visits per move, generation D won 2,538 games, lost 391 and drew 71 against **Position and mobility**. Its score was **85.78%** with a paired standard error of 0.60 percentage points. It scored 72.05% on 6×6, 91.35% on 8×8 and 93.95% on 8×10. With the original exploration setting it scored 83.62% over the same opening pairs.

The fixed-visit run used two workers, six opening plies, sizes `6,8,8x10`, seed 8457205 and generation D with SHA-256 `40b216c9e581bf0a015a733d57a830a191752f2b21867d054f301edf0b9aa864`.

The median neural search took 1.09 ms versus 0.38 ms for **Position and mobility**. That difference motivates the equal-time comparisons below.

### Equal search time

The challenger uses generation D. The opponent uses **Position and mobility** with the same Rust search. Each time control uses the same 450 opening pairs across three board sizes. A seed fixes openings, while scheduling still affects the number of completed visits. Compare the opponents within a row. The rows reuse openings.

| Time per move | Wins | Losses | Draws | Score | Paired SE | 6×6 | 8×8 | 8×10 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 10 ms | 737 | 143 | 20 | 83.00% | 1.14% | 62.00% | 92.17% | 94.83% |
| 40 ms | 740 | 133 | 27 | 83.72% | 1.12% | 62.33% | 91.67% | 97.17% |
| 80 ms | 743 | 137 | 20 | 83.67% | 1.11% | 61.33% | 93.83% | 95.83% |
| 120 ms | 748 | 126 | 26 | 84.56% | 1.07% | 61.17% | 94.50% | 98.00% |

The neural engine scored above 50% at each time limit on each board. Its lead was smallest on 6×6. The overall scores are close enough that these runs give little evidence of a trend with more time.

The earlier replay tool verified all 6,600 games from the default and equal-time comparisons, covering 377,590 plies. A separate check confirmed identical opening moves within each pair and across the four time limits.

The original exploration setting scored 83.83% at 10 ms, 84.67% at 40 ms and 83.78% at 80 ms. Other tests ran on the same laptop during some matches. The 10 ms comparison used seed 2450917, two workers, six opening plies and sizes `6,8,8x10`.

### Training history

Each generation used its predecessor for self-play and as the trainer's starting weights. A started with **Position and mobility** for self-play and randomly initialized weights. All used a hidden width of 32, minibatches of 128 and two PyTorch threads. The budget column gives full visits, cheap visits and the probability of using a cheap decision. Only full decisions with more than one legal action generated examples.

| Generation | Games | Budget | Examples | Self-play seed | Epochs | Training seed |
| --- | ---: | --- | ---: | ---: | ---: | ---: |
| A | 2,400 | 256 / 40 / 65% | 35,544 | 2301 | 20 | 77 |
| B | 6,200 | 384 / 48 / 62% | 111,946 | 124002 | 20 | 78 |
| C | 8,400 | 768 / 72 / 70% | 126,464 | 340051 | 24 | 79 |
| D | 4,400 | 1,024 full | 227,798 | 445903 | 24 | 80 |

The exact size schedules for `--sizes` were as follows. Repeating a size increases its frequency.

- A used `4,6,6x8,8,8,8`.
- B used `4,6,6x8,8,8,8,8,8x10`.
- C used `4,6,6,6x8,8,8,8,8,8,8x10,10,8x6`.
- D used `4,6,6x8,8,8,8,8,8x10,10,8x6`.

For D, 204,725 positions were used for training and 23,073 for validation. The exported checkpoint passed a Rust versus PyTorch comparison across six distinct vertex counts. The runner evolved during these experiments, including a change to use consistent math functions on native and WebAssembly builds. Regeneration from the seeds can produce different weights. Model files are separate from the source distribution.

| Challenger vs opponent | Visits per move | Opening seed | Wins | Losses | Draws | Score |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| A vs Position and mobility | 96 | 220019 | 130 | 61 | 9 | 67.25% |
| B vs A | 96 | 221108 | 258 | 127 | 15 | 66.38% |
| C vs B | 160 | 6851239 | 909 | 617 | 74 | 59.13% |
| D vs C | 160 | 441739 | 975 | 752 | 73 | 56.19% |

The first comparison used 6×6 and 8×8 boards. Subsequent comparisons added 8×10. All used six random opening plies. D scored 50.17% on 6×6, 56.83% on 8×8 and 61.58% on 8×10 against C.

### Training choices

Each comparison below used 160 visits per move, sizes `6,8,8x10` and six opening plies. The score belongs to the first method named. The first three used match seed 2199917. The last used 114809.

| Comparison | Pairs | Score | Paired SE |
| --- | ---: | ---: | ---: |
| B mixed budgets vs full budgets | 800 | 46.09% | 1.06% |
| B adjusted targets vs raw visits | 800 | 48.62% | 0.98% |
| Disagreement weighting vs standard training on B data | 800 | 53.47% | 1.04% |
| Disagreement weighting vs standard training on D data | 1,200 | 50.83% | 0.84% |

- **Budgets.** The full-budget comparison used 2,832 games at 384 visits and 54,736,128 total simulations. Mixed budgets used 54,731,280. Holding total simulations nearly constant gave the full-budget model more training examples despite fewer games. Full budgets are the runner default.
- **Targets.** Retraining on the same B data with `--raw-visits` gave no clear evidence for pruning. Both visit counts remain available for comparison.
- **Disagreement weighting.** With `--surprise` the trainer used the generating model as its reference. The larger repeat on D data did not establish an advantage, so generation D uses ordinary training.

### CPU inference

For each run, C played **Position and mobility** in 192 games at 192 visits per move, sizes `6,8,8x10`, seed 2090927 and six opening plies. All four runs completed 11,019 plies and scored 154 wins, 29 losses and 9 draws. The table combines total search throughput across both players with neural move latency and the process's observed peak working set.

| Mode | Game workers | Visits/s | Median | 95th percentile | Peak working set |
| --- | ---: | ---: | ---: | ---: | ---: |
| Inline | 1 | 170,437 | 1.76 ms | 2.65 ms | 13.3 MiB |
| Batch | 1 | 91,020 | 3.93 ms | 5.74 ms | 24.4 MiB |
| Inline | 4 | 639,145 | 1.85 ms | 2.81 ms | 29.2 MiB |
| Batch | 4 | 316,876 | 4.45 ms | 6.53 ms | 27.1 MiB |

Inline evaluation was faster for this small pointwise CPU model. Each batch run used one additional inference worker. That engine evaluated boards individually within a batch. The current implementation runs a single forward pass over the batch.
