# Self-play training review

The [open issues](Issues.md#go-network-playing-strength) list the experiments by priority. This review explains the evidence behind them. For settings and implementation details, see the [training guide](training/Readme.md) and [AI architecture](Architecture.md#ai-apis).

[Model inputs and initialization](#model-inputs-and-initialization) · [Search targets](#search-targets) · [Openings and replay](#openings-and-replay) · [Evaluation](#evaluation) · [Scaling](#scaling)

**Evidence.** Historical checks used Boards `d6bc0f6`, before the current encoder and self-play changes. The comparisons refer to [Goes at d6cc22a](https://github.com/PratherConid/Goes/tree/d6cc22a938b42d8e6c9257def534f68a9b5e13b1/ai) and [KataGo at d91ea85](https://github.com/lightvector/KataGo/tree/d91ea855110dae533f0aada947b2b7d78cc8a4e1), using its [synchronous example](https://github.com/lightvector/KataGo/blob/d91ea855110dae533f0aada947b2b7d78cc8a4e1/python/selfplay/synchronous_loop.sh#L45-L71). The checks below isolate specific behaviors. Playing-strength gains remain unmeasured.

## Model inputs and initialization

### Where features mix

The [Go graph starter](training/go-run.json) now has nine [message-passing blocks](training/networks.py). The examples below used the earlier three-block network. Each vertex receives its own state, its degree, the mean of its neighbors and the board mean. Two examples distinguish a lack of depth from a lack of information.

| Input | What the model can distinguish | What to test |
| --- | --- | --- |
| Empty 9×9 grid | In the first block only degree distinguishes sites. Two more blocks propagate that difference two edges inward. The central 3×3 still shares one policy logit. | Add depth and check when the center separates from the surrounding eight sites. |
| One 16-cycle or two disjoint 8-cycles | With identical starting features, all vertices have degree two and receive the same messages at every depth. Every output agrees across the two graphs. | Add component size or counts at specific graph distances. At distance four a vertex sees two distinct sites on the 16-cycle and one on an 8-cycle. [Goes computes these counts](https://github.com/PratherConid/Goes/blob/d6cc22a938b42d8e6c9257def534f68a9b5e13b1/ai/src/model/features.cpp#L94-L138). |

Both examples reproduced on CPU with the graph starter at `3c77dda` and seeds 0, 1, 2 and 2301. The checks used synthetic [empty-board features](src/games/go/neural/vertex.rs), with the same legal color at every site and no prior passes. Measure how often these ambiguities arise in the training distribution before adding more edges per vertex.

The [CNN](training/convolution.py) has a different limitation. With `connPx = 0`, identical vertex-to-cell assignments, vertex features and global inputs give identical predictions even if the graph edges differ. [Edge pixels](src/ai/grid.rs) can distinguish some of these graphs. A long edge crossing a vertex can still resemble two shorter edges meeting there. Compare encoders on pairs of boards where that difference changes a legal continuation.

### Which histories and rules look identical?

- **History.** In the [five-vertex example](Architecture.md#go-observations-and-history), two branches have the same legal actions and two previous boards, but a later recapture is legal in only one branch. Eight previous boards distinguish this pair. [Goes requires its history-aware Transformer](https://github.com/PratherConid/Goes/blob/d6cc22a938b42d8e6c9257def534f68a9b5e13b1/ai/src/train.cpp#L310-L313) for forced-pass-only play. Compare [occupancy depths](training/Readme.md#go-occupancy-history) on such positions with the same exact superko check in every run.
- **Rules.** The [Go graph](training/go-run.json) and [CNN](training/go-cnn-run.json) starters accept any `maxPlies`. The [global inputs](src/games/go/neural/descriptor.rs) omit the remaining plies. The same position can call for different moves with one ply left than it does in an uncapped game. When widening a [configuration matcher](training/Readme.md#game-configuration-matchers), check which rule differences the model can observe and evaluate each accepted setup separately.

### Initial scale matters before the first update

Fresh [uniform self-play](training/Readme.md#choose-the-self-play-teacher) bypasses the initial network. Its output scale still affects the learner’s first gradients.

- **Go.** The historical graph model at seed 2301 predicted about **+0.87** for the second seat on three openings despite a nearly uniform policy. On the synthetic 9×9 input above, the newer graph starter gave **−0.55** at that seed and ranged from **−0.85 to +0.98** across seeds 0–15. Both checks used earlier scalar heads. Repeat the calibration check on the pair probabilities, predicted margin distributions and resulting search utilities.
- **Othello.** At seed 404801 the historical [pointwise model](training/networks.py) predicted −0.954, −0.990 and −0.995 for the actor on boards of 36, 64 and 80 sites. That model used a scalar tanh head. The current model pools hidden activations with the same √N divisor and predicts one ahead/tied/behind distribution. Repeat the scale check on all three probabilities for both actors.

Compare smaller final weights and zero biases on fixed inputs. Measure gradients reaching the shared layers and calibration after the first updates. A zero weight matrix would block that head’s first gradient to those layers.

## Search targets

### How much should a second selection teach?

A **decision** chooses a complete move. A **row** teaches one choice along the path to that move. A Go turn offering two colors can produce a row for the site and another for the color at that site. [Forced selections](src/ai/selfplay/targets.rs) produce no row.

The [sampler](src/ai/selfplay/sampling.rs) chooses a complete move using pruned counts, then samples an ordered path for that move. [Replay](src/ai/runner/game_record.rs) divides one unit of weight equally among the trained rows. If the selected site received a single visit, that one visit can determine a color target worth half the decision’s weight.

In a historical three-seat check with five simulations per move, 14 of 37 color targets had only one visit. Measure that frequency in the live search tree before self-play normalizes the policy. A saved probability of one cannot distinguish a single visit from many identical visits.

Two training goals lead to different weights.

- **Finish the move actually played.** Compare spending more search at a sparsely visited prefix with downweighting that prefix according to its visit count.
- **Learn the distribution of complete moves.** Weight each conditional policy loss by the probability of reaching its prefix. Include other visited prefixes or correct for the probability of sampling them. Playing at a temperature changes how often each path appears.

In either case, keep the decision’s total value and ownership weights fixed. Changing a color target’s weight in the [combined loss](training/batches.py) currently changes the contribution of every head on that row.

### How much does a cheap search affect earlier decisions?

The [Go starters](training/go-run.json) allow up to 600 visits for a full search and 100 for a cheap one. Cheap searches start fresh without root noise. They save [outcome predictions](src/ai/runner/decision.rs) even when the [sampler](src/ai/runner/weighting.rs) assigns zero copies. Their values still enter the [three temporal targets](src/ai/runner/game_record.rs) of earlier decisions.

For a [horizon](src/ai/tensors.json) with coefficient `c` and N sites, each searched decision takes a fraction `f = 1 / (1 + cN)` of the remaining weight. On 81 sites the shortest horizon gives the current search about 44% and the next search about 25%. That second search can be cheap. To isolate its effect, hold the trajectories and policy targets fixed and recompute the temporal labels with and without those estimates. Report the change in effective horizon as well as prediction error.

### What “surprise” changes

| When applied | Which examples change? |
| --- | --- |
| [Boards during collection](src/ai/runner/weighting.rs) | The effective search prior and initial evaluator prediction determine surprise. Rust resolves a sample count per decision at game end. Its prefixes share the same count. |
| [Goes](https://github.com/PratherConid/Goes/blob/d6cc22a938b42d8e6c9257def534f68a9b5e13b1/ai/src/training/self_play.cpp#L65-L121) and [KataGo](https://github.com/lightvector/KataGo/blob/d91ea855110dae533f0aada947b2b7d78cc8a4e1/cpp/program/play.cpp#L2112-L2169) during collection | The search prior supplies the reference. A sufficiently surprising cheap turn can receive positive training weight even if its initial weight was zero. |

For example, take two full turns with policy surprise 0.10 each and one cheap turn with 0.35. With half the weight allocated to policy surprise and no value surprise, the Goes threshold is 1.5 × 0.10. The cheap turn contributes 0.20 above that threshold. The three weights become 0.75, 0.75 and 0.50 before stochastic rounding.

Validation games use the [same sampling rules](training/Readme.md#visit-reduction-and-surprise-sampling). To measure calibration on all decisions, keep a separate sample without visit reduction or surprise sampling. Compare calibration by seat, especially when the realized game result influences selection.

### Whose result and which objective?

[Boards’ Go utility](src/games/go/utility.rs) combines the rank and static components of [Goes’ pairwise utility](https://github.com/PratherConid/Goes/blob/d6cc22a938b42d8e6c9257def534f68a9b5e13b1/ai/src/mcts/utility.cpp#L19-L61). Search uses the predicted pairwise results and the expectation of the bounded score term over [pairwise margin distributions](training/Readme.md#score-distribution). The scalar [final points](training/Readme.md#how-training-examples-are-formed) serve analysis. Test the effect of the optional per-seat utility loss with the same search objective and the same margin targets.

### Six policy predictions from two stored targets

KataGo’s version 15 example uses [current and next-turn policies](https://github.com/lightvector/KataGo/blob/d91ea855110dae533f0aada947b2b7d78cc8a4e1/cpp/dataio/trainingwrite.cpp#L1170-L1176) for [two direct and two softened predictions](https://github.com/lightvector/KataGo/blob/d91ea855110dae533f0aada947b2b7d78cc8a4e1/python/katago/train/metrics_pytorch.py#L637-L695), plus [two optimistic predictions](https://github.com/lightvector/KataGo/blob/d91ea855110dae533f0aada947b2b7d78cc8a4e1/python/katago/train/metrics_pytorch.py#L707-L774) that reweight the current policy. Boards’ Go starters train ordinary and [softened predictions](training/Readme.md#softened-policies) for three search distributions, one at the current choice and one at each of the next two non-forced choices. Each loss uses the legal mask of its target choice.

A future choice may select a color within the current move or belong to the same seat after a chance event. KataGo’s next-turn offset corresponds to the opponent’s next decision in ordinary Go. Boards’ offset follows the sequence of genuine choices across games.

## Openings and replay

### Starting partway through play

Boards treats [`opening`](src/ai/runner/play.rs) as an absolute ply threshold. A saved branch at ply 12 gets no extra random moves from `opening = 4`. [Go](src/games/go/mod.rs) samples uniformly among legal placements and passes only when none exist. [Goes](https://github.com/PratherConid/Goes/blob/d6cc22a938b42d8e6c9257def534f68a9b5e13b1/ai/src/training/self_play.cpp#L292-L316) samples from the network policy during the opening.

Compare uniform and policy openings with the same length distribution. For starts from saved games, specify whether the requested length counts from the root or from the selected node. Track the number of distinct positions that actually reach a full search.

### Forks, side searches and reanalysis

KataGo revisits positions in three ways. Each supplies different evidence about the continuation.

| Revisit a position by | Which targets are justified? |
| --- | --- |
| [Playing a fork to completion](https://github.com/lightvector/KataGo/blob/d91ea855110dae533f0aada947b2b7d78cc8a4e1/cpp/program/play.cpp#L2437-L2520) | The branch supplies its own result and ownership. Keep branches with shared history in one validation group. |
| [Searching an alternative](https://github.com/lightvector/KataGo/blob/d91ea855110dae533f0aada947b2b7d78cc8a4e1/cpp/program/play.cpp#L2176-L2213) | The new search supplies a policy and search estimates. Mask any outcome or ownership label that would have to come from another line. |
| [Reanalyzing a cheap turn](https://github.com/lightvector/KataGo/blob/d91ea855110dae533f0aada947b2b7d78cc8a4e1/cpp/program/play.cpp#L1453-L1488) | Retain the original result as evidence about the continuation actually played. Replacing a search value also changes earlier temporal targets. Record which search supplied each estimate. |

Complete forks are the simplest first experiment because they already have all the labels needed by the current loss.

### How a decision gets into a batch

The [sampler](src/ai/runner/training/sampling.rs) draws from the entire retained training split. Suppose **G** games contain **N** retained decision copies in total. One game has **D** copies, **m** of which belong to a particular decision. The probability of drawing that decision is `m / (G × D)` with `sampleBy: "game"` and `m / N` with `"decision"`.

For example, consider two decisions with one copy each. If one game contains five copies in total and the other contains 46, game sampling makes the first decision **9.2 times** as likely to be drawn. Decision sampling gives both equal probability.

[Training credit](src/ai/runner/training/sampling.rs) counts all new training rows, while [batch size](src/ai/runner/training/fit.rs) counts decisions. A two-row decision earns and spends twice the row credit of a one-row decision but carries the same base loss weight. A small final batch still takes one optimizer step. Compare row and decision allowances at equal compute, recording unique decisions, rows and optimizer steps.

### How long examples survive

The [replay window](src/ai/runner/training/data/schedule.rs) follows [Goes](https://github.com/PratherConid/Goes/blob/c817ad98337f2106453feeec7073a69d37fb6736/ai/src/train.cpp#L454-L465) and [KataGo](https://github.com/lightvector/KataGo/blob/d91ea855110dae533f0aada947b2b7d78cc8a4e1/python/shuffle.py#L414-L435) in growing with usable rows. The initial training allowance includes every training row, even when the first collection greatly exceeds the window. In Boards, a decision can also take several rows. Compare the current window with one based on unique decisions. Measure the age and representation of each source after eviction.

## Evaluation

### Which distribution should decide promotion?

A run can schedule two random rectangles for each fixed 9×9 game and allocate four of eight [match pairs](src/ai/runner/training/settings/evaluation.rs) to each source. Replay probabilities depend on how many training decisions or games each source contributes to the retained window.

A model scoring 1.0 on one source and 0.25 on the other averages 0.625, clearing the 0.55 threshold for that opponent. Decide whether acceptable performance on every source is required. By default, self-play uses the latest candidate. [Teacher selection](training/Readme.md#choose-the-self-play-teacher) ties the next collection to promotion only with `teacherPolicy: "promoted"`.

### What does the standard error measure?

A pair plays the same opening with seats reversed. The [scorer](src/ai/runner/evaluate.rs) reports uncertainty across all pair scores (`pairedSE`) and, when enough pairs qualify, uncertainty within a fixed source mix (`fixedMixSE`). Two examples with four pairs per source show why this matters.

| Pair scores by source | Overall score | Pooled standard error | Fixed-mix standard error |
| --- | ---: | ---: | ---: |
| A always 1, B always ½ | 0.75 | 0.0945 | 0 |
| A and B each have two 1s and two ½s | 0.75 | 0.0945 | 0.1021 |

All variation in the first example comes from differences between sources. Four identical observations within a source give weak evidence about future games. [Promotion](src/ai/runner/training/promotion.rs) applies the optional penalty to the pooled estimate. The [penalty defaults to zero](src/ai/runner/training/settings.rs) when evaluation is enabled.

[Evaluation](training/Readme.md#paired-evaluation) reuses openings by default. Reserve independent openings for the final estimate of the selected model’s strength. For [multiplayer matches](src/ai/runner/lineup.rs), define how to rotate seats, weight opponent lineups and score shared wins before interpreting a pooled score.

## Scaling

### How much RAM does the replay window require?

The [replay buffer](src/ai/runner/training/data/window.rs) holds whole games in RAM. The [sampler](src/ai/runner/training/batches.rs) borrows rows directly. A fixed number of rows can occupy different amounts of memory as graph sizes and encoder widths change. Measure peak usage during collection, when incoming games overlap the previous window, and during offline retraining, when the entire imported dataset is resident.
