# Othello engine measurements

Generation D is the reference checkpoint. It is a small CPU policy and value network trained on Boards self-play. All scores below count half a point for a draw. Each pair uses a common random opening and reverses player assignments. Standard errors are computed over pair scores. These measurements describe this engine and these boards on one laptop. They do not estimate a human rating.

## Exploration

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

The [search code](../src/ai/tree.rs) tracks the sum of squared deviations `M2` in the acting seat’s value. For `n > 1` visits it estimates `s = sqrt((M2 + 2 × 0.4²) / (n + 1))`. The exploration multiplier becomes `1.5 × (0.15 + 0.85 × s / 0.4)`. The prior and scale are inspired by [KataGo's exploration settings](../../KataGo/cpp/search/searchparams.cpp#L328). The small-sample estimate includes two prior observations.

These development comparisons used separate experimental builds with identical model weights, six opening plies, sizes `6,8,8x10` and two game workers. The adaptive versus original fixed-visit runs used seed 6535193, adaptive versus narrow used 7165467 and the rest used 1023579.

## Default play budget

At 96 visits per move, generation D won 2,538 games, lost 391 and drew 71 against **Position and mobility**. Its score was **85.78%** with a paired standard error of 0.60 percentage points. It scored 72.05% on 6×6, 91.35% on 8×8 and 93.95% on 8×10. With the original exploration setting it scored 83.62% over the same opening pairs.

To repeat the comparison, build the [runner](Readme.md#run-a-small-experiment), supply a local checkpoint and use a fresh output file. The measurements use the generation D file with SHA-256 `40b216c9e581bf0a015a733d57a830a191752f2b21867d054f301edf0b9aa864`.

```powershell
& $runner match --model ".\models\othello\generation-d.json" --against position-mobility --visits 96 --games 3000 --workers 2 --seed 8457205 --opening 6 --sizes 6,8,8x10 --output fixed.jsonl
```

The median neural search took 1.09 ms versus 0.38 ms for **Position and mobility**. That difference motivates the equal-time comparisons below.

## Equal search time

The challenger uses generation D. The opponent uses **Position and mobility** with the same Rust search. Each time control uses the same 450 opening pairs across three board sizes. A seed fixes openings, while scheduling still affects the number of completed visits. Compare the opponents within a row. The rows reuse openings.

| Time per move | Wins | Losses | Draws | Score | Paired SE | 6×6 | 8×8 | 8×10 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 10 ms | 737 | 143 | 20 | 83.00% | 1.14% | 62.00% | 92.17% | 94.83% |
| 40 ms | 740 | 133 | 27 | 83.72% | 1.12% | 62.33% | 91.67% | 97.17% |
| 80 ms | 743 | 137 | 20 | 83.67% | 1.11% | 61.33% | 93.83% | 95.83% |
| 120 ms | 748 | 126 | 26 | 84.56% | 1.07% | 61.17% | 94.50% | 98.00% |

The neural engine scored above 50% at each time limit on each board. Its lead was smallest on 6×6. The overall scores are close enough that these runs give little evidence of a trend with more time.

The [replay tool](replay.mjs) verified all 6,600 games from the default and equal-time comparisons, covering 377,590 plies. A separate check confirmed identical opening moves within each pair and across the four time limits.

The original exploration setting scored 83.83% at 10 ms, 84.67% at 40 ms and 83.78% at 80 ms. Other tests ran on the same laptop during some matches. Use the following commands for the 10 ms comparison.

```powershell
& $runner match --model ".\models\othello\generation-d.json" --against position-mobility --ms 10 --games 900 --workers 2 --seed 2450917 --opening 6 --sizes 6,8,8x10 --output arena.jsonl
& $python training/evaluate.py arena.jsonl
```

## Training history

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

## Training choices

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

## CPU inference

For each run, C played **Position and mobility** in 192 games at 192 visits per move, sizes `6,8,8x10`, seed 2090927 and six opening plies. All four runs completed 11,019 plies and scored 154 wins, 29 losses and 9 draws. The table combines total search throughput across both players with neural move latency and the process's observed peak working set.

| Mode | Game workers | Visits/s | Median | 95th percentile | Peak working set |
| --- | ---: | ---: | ---: | ---: | ---: |
| Inline | 1 | 170,437 | 1.76 ms | 2.65 ms | 13.3 MiB |
| Batch | 1 | 91,020 | 3.93 ms | 5.74 ms | 24.4 MiB |
| Inline | 4 | 639,145 | 1.85 ms | 2.81 ms | 29.2 MiB |
| Batch | 4 | 316,876 | 4.45 ms | 6.53 ms | 27.1 MiB |

Inline evaluation was faster for this small pointwise CPU model. Batch mode remains available to measure future evaluators. Each batch run used one additional inference worker. No engine test needed 16-way parallelism.
