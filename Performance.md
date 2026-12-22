# Go CNN self-play performance, 21–22 December 2026

**Goes generated 4.65× as many games per minute as Boards in the first two logged neural iterations**, using two GPUs to Boards’ one. A separate single-GPU test found a 2.47× gap in the first neural iteration. Within Boards, hashing each input once on the game worker and retaining prediction reuse cut 500 games from 17m55s to 8m49s (**2.03× visits/s**). Giving each request its own row in arrival order (FIFO) took 9m47s.

## Original training run

Boards `3fb3a70` used one RTX 5090, an EPYC 9J14 with a 92.16-core quota, 128 workers, four games per worker, batch limit 128, a 250 µs wait and a 512 MiB prediction cache. Explicit flags overrode the local worker-default change.

[The run](training/go-cnn-run.json) draws 7–13 by 7–13 rectangles on a 13×13 grid. Its CNN has 13 residual blocks of width 128. Each iteration targets 500 games with 600 visits per full search and 100 per cheap search (75% probability).

| Original iteration | Self-play | Optimizer | Visits/s | Evaluated rows/s | Cache hits | Merged requests |
|---|---:|---:|---:|---:|---:|---:|
| 2 | 1,074.6 s | 11.6 s | 14,305 | 10,993 | 15.54% | 0.15% |
| 3 | 932.1 s | 7.7 s | 13,815 | 10,322 | 22.87% | 0.38% |

Self-play consumed over 98% of both iterations. Iteration 1 used a uniform evaluator. A visit counts search work. A neural row counts one input the network actually evaluated.

Full batches contained 94.1% and 94.7% of rows. Batches of 16 or fewer contained under 0.7%. The largest batch occupied at most 1.11 MiB against a 32 MiB cap. The final 50 completions took 6.0% and 8.1% of elapsed time.

**The ETA overstated remaining time by 9.1×.** All 500 games can start together. The [ETA](src/ai/runner/training/logging/selfplay.rs#L77-L80) extrapolates from completions alone. At game 50 of iteration 3 it predicted 4,225 seconds remaining. Only 463 remained. Report active games, visits/s and neural rows/s during collection.

## Goes training logs on the same server

I counted completed games in both `/root/goes_runs/rect_7_7_to_13_13_{scratch,fork}/train.log` files and checked the counts against both trainer states. Rates use total games divided by total [self-play time](https://github.com/PratherConid/Goes/blob/ade2f858879f2aa22bf4f957d3133a77f6f62657/ai/src/train.cpp#L887-L930), excluding optimization, uniform play and seven collections interrupted by documented pauses. Scratch log lines 1014 and 1519 report 500 games in 256.3 s and 501 in 176.0 s.

| Collection | GPUs | Games | Seconds | Games/min | Neural rows/s |
|---|---:|---:|---:|---:|---:|
| Boards 2–3 | 1 | 1,000 | 2,006.7 | 29.9 | 10,681 |
| Goes scratch 2–3 | 2 | 1,001 | 432.3 | 138.9 | 66,102 |
| Goes scratch 2–566 | 2 | 281,294 | 81,640.2 | 206.7 | 66,254 |
| Goes fork 1,384–1,860 | 2 | 237,781 | 60,633.6 | 235.3 | 67,565 |

Both Goes runs used 512 concurrent games. About 4.9% started from forks. [Inference timers](https://github.com/PratherConid/Goes/blob/ade2f858879f2aa22bf4f957d3133a77f6f62657/ai/src/mcts/nn_server.cpp#L45-L76) summed to 3.75 seconds per wall second, requiring at least four parallel inference workers. Boards used one. Goes defaulted to 600/100 visits, but the logs omit overrides. Its first two neural iterations averaged 138 plies per game versus 96 in the resumed run. Comparing late Goes with early Boards exaggerates the gap.

## Goes on one GPU

I ran [Goes c817ad9](https://github.com/PratherConid/Goes/tree/c817ad98337f2106453feeec7073a69d37fb6736/ai) with PyTorch 2.14.1, the same board program, CNN width, 600/100 visits without growth, 128 game threads, one inference thread and batch limit 128. The first neural collection finished 500 games in 435.4 s (68.9 games/min), versus Boards’ 1,074.6 s (27.9 games/min).

Goes evaluated 22,106 rows/s, close to the experimental Boards worker hash at 22,313. Goes averaged 19,250 rows per completion versus 23,591, including work on unfinished games. [Each Goes worker reuses a board](https://github.com/PratherConid/Goes/blob/c817ad98337f2106453feeec7073a69d37fb6736/ai/src/training/self_play.cpp#L187-L205). The 128 boards averaged 98.6 vertices, but completed games averaged 89.6 vertices and 116 plies. Boards drew 500 seeds, averaging 98.5 vertices and 136 plies. Weights and visit allocation also differed.

At 60/10 visits, [Goes](https://github.com/PratherConid/Goes/blob/c817ad98337f2106453feeec7073a69d37fb6736/ai/src/mcts/nn_server.cpp#L24-L81) evaluated about 20,400 rows/s, against Boards’ 11,231 unmodified and about 20,000 with FIFO. The two Goes collections took 111.5 and 66.8 seconds for a target of 500 games each.

## Boards at 600/100 visits

I used scratch release builds of `boards-ai selfplay` with the saved iteration 1 network, seed 2301 and tasks 500–999. Every board, seed and search plan matched the original iteration 2. Times include loading the model. These standalone tests wrote game records and skipped the training collector's overlapping verification and storage.

| Queue | Seconds | Visits | Visits/s | Neural rows | Identical move sequences |
|---|---:|---:|---:|---:|---:|
| Saved iteration 2 | 1,074.6 | 15,371,900 | 14,305 | 11,812,357 | Reference |
| FIFO | 587.5 | 15,356,600 | 26,141 | 13,993,557 | 498/500 |
| Hash once on worker | 528.7 | 15,351,200 | 29,038 | 11,795,561 | 494/500 |

All 1,000 games passed the unmodified runner's replay audit. Results matched the original in 499 FIFO games and 498 with worker hashing. These are single runs. Worker hashing served 2,191,625 requests from cache and merged only 5,438. It saved 104 seconds in network calls over FIFO, spent about 47 more gathering requests and storing predictions, and finished 10% sooner.

The final 10% of FIFO playing time processed only 0.63% of rows, averaging 2.9 rows per batch. [Goes keeps games in progress](https://github.com/PratherConid/Goes/blob/c817ad98337f2106453feeec7073a69d37fb6736/ai/src/training/self_play.cpp#L216-L257) at iteration boundaries. This avoids waiting for every game to finish but allows a game's network to change between moves.

## Where the time goes

[The inference thread](src/ai/batch.rs#L155-L190) collects requests, checks the prediction cache, groups equal pending inputs, calls Python, inserts predictions and delivers replies in sequence. [The logged forward timer](src/ai/batch/metrics.rs#L47) covers 471.6 s in iteration 2 and 400.0 s in iteration 3, about 43–44% of self-play. It includes Rust packing, both directions of the pipe, transfers, PyTorch and output validation. It excludes gathering, cache maintenance and reply delivery. Queue time sums overlapping waits across games and cannot be added to wall time.

In the first network's 600/100 opening probe, [Rust's forward call](src/ai/runner/python.rs#L70) averaged 5.03 ms for full batches after 100 warm-up batches. Packing and framing consumed 0.13 ms, writing to Python 0.56 ms and CUDA events around the network measured 3.65 ms.

Separately, I ran one captured 128-row batch from the second network in a loop. The warmed [Python predictor](training/serve.py#L32-L36) took 2.84 ms with host arrays and 2.55 ms with GPU-resident tensors. CUDA graph replay took 2.24 ms on this fixed shape. Real batches vary in total vertices even at 128 games. FP16 with channels-last layout took 1.36 ms but changed policy logits by up to 0.0036 in this batch. These timings apply only to inference.

## Isolating inference costs

I reran tasks 500–999 at 60/10 visits. Playing time excludes model startup.

| Request handling | Playing time for 500 games |
|---|---:|
| Unmodified | 46.2 s |
| Current settings, instrumented | 48.8 s, 44.9 s |
| `--cache-mib 0`, merging still active | 64.1 s unmodified, 62.8 s instrumented |
| Prediction cache only | 42.9 s |
| FIFO, one input per request | 33.2 s, 33.5 s |
| Compute one hash per request on the game worker, retain both lookups | 28.7 s, 28.1 s |

[Input hashing](src/ai/tensors.rs#L183-L188) reuses the topology fingerprint but walks every feature float on each hash. The per-batch table starts empty and grows. [Cache insertion](src/ai/predictions.rs#L46-L72) checks membership, removes the oldest entries and inserts new entries. All these operations compete with starting the next GPU batch. Setting the cache budget to zero still pays for the per-batch table and sends many more positions to the network. The worker experiment preserved exact equality checks on matches.

### Checking the original 600/100 workload

I searched up to five decisions halfway through each of 1,000 saved games, checking the original setup, plan, model and seed. Applying each saved move kept positions identical. I reversed the order of the first three variants for the second set and tested worker hashing without merging separately.

| Original games | Decisions | Visits | Requests | Current | Worker hash | FIFO | Worker hash without merging |
|---|---:|---:|---:|---:|---:|---:|---:|
| 500–999 | 2,433 | 538,800 | 523,662 | 45.0 s | 22.6 s | 22.3 s | 23.75 s |
| 1,000–1,499 | 2,500 | 544,000 | 546,464 | 44.9 s | 23.2 s | 23.4 s | 24.67 s |

Visit and request counts matched across all four variants in each row. The current queue merged only 45 requests in the first set and zero in the second. Once hashes were computed on workers, removing merging showed no further speedup. Most of the time difference came from network calls and cache insertion.

Cache hits were 10.4% and 17.9% in midgames. Separate opening probes of about 425,000 requests per model saw 25.4% and 49.6% hits. Worker hashing took 12.9 and 13.3 s in those probes, against 17.0 and 15.9 s for FIFO.

In the first set the current thread spent 13.0 s gathering, 20.5 s in the forward call, 10.3 s inserting results, 1.2 s delivering replies and 0.05 s idle. The worker hash brought gathering and insertion together down to 3.7 s. FIFO brought those two stages down to 0.7 s but required more network evaluations. Sampled GPU utilization rose from about 20% to 41% with worker hashing and 48–50% with FIFO across the two sets.

A separate counter run over the same 523,662 requests found 3,775,461 feature scans on the inference thread, or **7.21 hashes per request**. That traversed 20.39 GB of float data, counting repeated reads. Reserving the pending table's capacity up front reduced the average to 5.69 scans and time from 44.2 s to 37.3 s. In batches of 128 without hits or merges, gathering alone took 603 scans before reservation and 383 after.

### Tuning with the existing queue

I varied one setting at a time on the first midgame set. The instrumented control used 128 workers × 4 games, a batch limit of 128 and a 250 µs wait.

| Change | Playing time | Mean batch |
|---|---:|---:|
| Control | 44.2 s | 104.6 |
| Wait 0 µs | 44.2 s | 98.4 |
| 128 workers × 1 game | 41.7 s | 90.9 |
| 32 workers × 16 games | 42.2 s | 104.6 |
| Batch limit 64 | 62.5 s | 58.6 |
| Batch limit 256 | 39.6 s | 159.8 |

Treat these as single measurements. With one game per worker, the scheduler replaced completed games from the remaining tasks. Cache hits rose from 10.4% to 14.0%.

[Each game](src/ai/runner/worker.rs) can have one inference request outstanding. Workers mostly wait for answers. In three six-second samples during full batches of the worker-hash run, Linux reported just 3.65–3.68 CPU cores in use by Rust and 0.63 by Python. Adding CPU capacity looks unlikely to help this workload.

### Reproducibility

Each 60/10 variant reproduced at least 498 of the unmodified runner's 500 move sequences. I isolated task 917 and duplicated each input to hold batch size constant, taking the first prediction. With the same checkpoint, seed and 60 visits, batch size 64 chose vertex 26 and batch size 128 chose vertex 36. One visit shifted. Floating-point differences with batch shape can change a search.

## The separate training replay cache

[Verifying and storing](src/ai/runner/training/data/mod.rs#L67-L106) iteration 2 separately took 3.51 s including 0.83 s reading and parsing, with 214 MiB written. This work normally overlaps play.

[Replay sampling](src/ai/runner/training/batches.rs) draws decisions. [The loader](src/ai/runner/training/data/features.rs) caches whole decoded games. Iteration 3's window held 13,473 decisions in 474 games (91.2 MiB). After warming, the default 256 MiB cache missed zero times in 16,384 uniform draws.

Using all 44,246 decisions from three iterations (291.3 MiB) caused 2,162 misses and 411 MiB of reads in 0.55 s for the same draw count with a warm OS file cache. Raising `training.cacheMiB` to 1,024 eliminated those misses.
