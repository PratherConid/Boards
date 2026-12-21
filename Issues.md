# Boards open issues

[Games and controls](#games-and-controls) · [AI search and training](#ai-search-and-training) · [Go network playing strength](#go-network-playing-strength) · [AI implementation review](#ai-implementation-review) · [Architecture review](#architecture-review)

## Games and controls

Prioritize setup, position review and switching between games before further game generalizations.

- [ ] **01 · Inspect layers of a spatial board.** Add Goes’ adjustable depth fading and slice view so players can see interior vertices. Add controls for roll, numeric focus coordinates, distance, scale and field of view. [Goes depth controls](https://github.com/PratherConid/Goes/blob/c817ad98337f2106453feeec7073a69d37fb6736/src/renderer.ts#L3068) · [Goes roll](https://github.com/PratherConid/Goes/blob/c817ad98337f2106453feeec7073a69d37fb6736/src/camera.ts#L250) · [Boards camera](src/web/board/camera.ts)

- [ ] **02 · Handle perpetual check (长将) and perpetual chase (长捉) in Xiangqi.** Boards currently applies the ordinary Chess repetition rules to Xiangqi. Choose and document a rules standard, then use the move history on the active branch to distinguish repeated checks and chases from ordinary repetition. Cover one-sided and mutual cases, mixed check and chase sequences, and ordinary Chess repetition in tests. [Chess adjudication](src/games/chess/adjudication.rs) · [Xiangqi tests](test/xiangqi.test.ts)

### Optional Goes features

- [ ] **03 · Offer color themes.** Let players change the board and interface colors while preserving the stone colors defined by the game.

- [ ] **04 · Show position thumbnails in the history panel.**

- [ ] **05 · Support additional Goes command aliases.** Reuse the corresponding Boards commands. [Goes commands](https://github.com/PratherConid/Goes/blob/c817ad98337f2106453feeec7073a69d37fb6736/src/renderer.ts#L1807) · [Boards commands](src/core/commands.ts)

- [ ] **06 · Allow automatic play of forced moves in local Go.** Offer an opt-in setting to play the sole legal placement or pass when none is available. [Goes behavior](https://github.com/PratherConid/Goes/blob/c817ad98337f2106453feeec7073a69d37fb6736/src/renderer.ts#L1616)

**Ignored setup requests.** Keep [board and rule presets](src/games/go/web/setup.ts) independent. The combined Goes preset picker and an editor for saving and reusing setups are out of scope.

## AI search and training

See the [AI implementation review](#ai-implementation-review) for code structure and correctness issues. Keep AI tests and benchmarks on this laptop within the [15-worker total](Architecture.md#contract-checks), including nested threads.

### Search and evaluation

- [ ] **07 · Test parallel search within one game.** Compare the current single-threaded search with workers sharing a tree and using virtual loss to discourage duplicate exploration. Measure playing strength at equal time as well as throughput. [Search](src/ai/search.rs)

- [ ] **08 · Test pruning during search.** Measure the effect of skipping moves unlikely to catch the leading move in visits before the budget runs out. Keep this experiment separate from pruning training targets. [KataGo methods](https://github.com/lightvector/KataGo/blob/d91ea855110dae533f0aada947b2b7d78cc8a4e1/docs/KataGoMethods.md)

- [ ] **09 · Compare time allocation strategies for live play.** Compare alternatives with the current share of remaining time and increment. Track playing strength and losses on time. [Live move budget](src/match/engine.ts)

- [ ] **10 · Compare value targets and search corrections.** Test whether predicting score margins helps alongside [Go’s pairwise ranking targets](training/Readme.md#how-training-examples-are-formed). Test additional auxiliary heads, uncertainty weighting and correction of systematic errors in subtree values separately. [Existing losses](training/batches.py)

- [ ] **11 · Extend neural training beyond Go and Othello.** Reuse the [training loop](training/Readme.md) and [neural interface](Architecture.md#neural-evaluation). Give each game its own observation, action mapping, utility decoding and configuration match. Verify a replay, batched evaluation and exported model on the cases below.

| Game | What the encoder and tests must distinguish |
| --- | --- |
| Quantum Go | Entangled groups, selection order, group sizes, touch and failure rules, and pending resolver. Separate owner choices, random collapses and recovery passes through a retry. |
| Chess | Same piece symbols with different Datalog rules, forward geometry, rights, check and draw settings. Cover randomized openings, promotions and checkmate at the root. |
| Amazons | Blocked vertices, movement rules and the temporary position that permits a shot through the vacated square. |
| Checkers | Compulsory captures, promotion and the current jump path, including a forced step between two choices. |
| Dots and Boxes | Different face lists on the same graph, both endpoint orders, claimed edges, face ownership and extra turns. |
| Hex | Goal boundaries, the swap option and seat-to-color assignments before and after a swap. |
| Gomoku | Identical occupancy with different winning line lengths. |

### Model selection and validation

- [ ] **12 · Explain what a Boards checkpoint covers.** The [MCTS picker](src/web/mcts-fields.ts) lists compatible checkpoints by filename and short ID. Show why a model matches the current setup or why an imported model was filtered out. Use the existing [game configuration matcher](src/ai/evaluators.ts) to explain discovery. Report [encoder and CNN grid errors](src/ai/encoder.rs) separately when the model is selected. Distinguish training sources from accepted alternatives in [exported metadata](src/ai/model.rs) and show the selected model’s training and evaluation details. [Model discovery](Architecture.md#model-discovery-and-the-ui)
  - For model authors, extend the [feature description](src/ai/model.rs) beyond ordered channel names. Include units, normalization, valid ranges and how the encoder represents missing values.

- [ ] **13 · Support multiplayer evaluation and promotion.** Extend [paired evaluation](src/ai/runner/evaluate.rs) and promotion to games with more than two seats. Rotate players evenly across seats on the same setup and opening, record each lineup and account for shared wins.

- [ ] **14 · Check board families separately before promotion.** [Promotion](src/ai/runner/training/promotion.rs) currently checks the combined score for each opponent and budget. Allow explicit family thresholds and independent final holdouts. Report latency, peak memory and throughput alongside the [per-family scores](src/ai/runner/evaluate.rs).

- [ ] **15 · Improve validation splits and sampling reports.** Extend [topology grouping](src/ai/runner/topology.rs) beyond transposed rectangles using game-defined equivalences. Distinguish unseen games, seeds, boards and families. The [coverage report](src/ai/runner/training/data/coverage.rs) already shows game counts and sampling probabilities. Compare those counts with requested quotas and report rejected inputs and time by family. Compare strength per training hour as well as retained examples per second.

### Training experiments

- [ ] **16 · Evaluate the effect of Go history depth.** Compare [configurable occupancy depths](training/Readme.md#go-occupancy-history) and full-history models under forced-pass-only superko. [Goes requires a history-aware Transformer](https://github.com/PratherConid/Goes/blob/ade2f858879f2aa22bf4f957d3133a77f6f62657/ai/src/train.cpp#L322-L329) for that pass rule. Use the [five-vertex counterexample](Architecture.md#go-observations-and-history) and keep exact rule history in Rust.

- [ ] **17 · Improve targets for later selections.** For choices within a move that received few visits, compare spending more search on them with reducing their weight in training. [Decision records](Architecture.md#self-play-records-and-replay)

- [ ] **18 · Compare self-play strategies on Go.** Test policy-only openings, mixed budgets, reduced search in decided positions, surprise weighting and resignation separately at comparable cost. Compare fixed and growing replay windows. [Sampling and validation](training/Readme.md#sampling-and-validation)

- [ ] **19 · Extend augmentation beyond Go grid orientations.** Let games define valid transformations for observations, histories, rules, seat assignments, selections, legal actions and labels. Keep transformed examples in the original validation group. [Current augmentation](training/Readme.md#training-orientations)

- [ ] **20 · Improve run diagnostics.** Record where each run stopped and resumed. Retraining stops at the first rejected input. Before optimization, report accepted and rejected inputs by source and explain each rejection. [Collection](src/ai/runner/training/collection/mod.rs) · [Run state](src/ai/runner/training/run.rs)

### Deferred work

**Future game types.** Hidden information and simultaneous decisions need explicit player observation and decision interfaces. Never expose hidden state to the acting player's evaluator.

**Graph search.** Keep statistics separate for each path. Reconsider sharing nodes only if measurements show substantial repeated work after prediction caching and subtree reuse. [Search tree](Architecture.md#search-tree)

## Go network playing strength

These priorities reflect how directly each issue could affect play. The [self-play review](AI_Review.md) did not measure win-rate gains. Compare one change at a time at equal training cost, using fresh paired openings and the same search budget for both players.

### Highest priority

- [ ] **21 · Test what the graph network and CNN can distinguish.** In the [review](AI_Review.md#where-features-mix), the three-layer graph network gave all nine central intersections of an empty 9×9 board the same policy logit. Test whether deeper message passing or counts of vertices at different distances resolve this limitation. Compare wider and deeper versions of both starter networks at equal cost.

- [ ] **22 · Check value head initialization.** The [original initialization check](AI_Review.md#initial-scale-matters-before-the-first-update) found a second-seat prediction near +0.87 on three opening boards with seed 2301. Repeat it with the current pairwise head, measuring probabilities and implied seat utilities. Compare smaller output weights and zero biases across seeds. Check initial predictions, gradients and early learning while keeping the first self-play collection uniform.

### Second priority

These Go experiments expand the work on [self-play strategies](#training-experiments) and [prediction targets](#search-and-evaluation).

- [ ] **23 · Compare replay sampling and window sizes.** Compare the existing [game and decision sampling modes](training/Readme.md#sampling-and-validation) within each board family. Uniform game sampling gives each decision in a short game more weight. Separately test the starters’ 128-game window against a growing window based on unique decisions. [Replay sampling](AI_Review.md#how-a-decision-gets-into-a-batch) · [Window size](AI_Review.md#how-long-examples-survive)

- [ ] **24 · Isolate the effect of cheap searches on later targets.** Self-play now starts every search with fresh visits, disables exploration noise on cheap turns and uses their values in earlier temporal targets. In a future long training study, isolate the effect of cheap search quality on those labels. [Self-play exploration](training/Readme.md#self-play-exploration)

- [ ] **25 · Test surprise weighting during self-play.** The current option reweights examples during training. Cheap searches have saved values and path counts but no policy rows. Investigate whether including unusually informative cheap turns improves learning. Check value calibration on an unbiased sample. [Surprise weighting](AI_Review.md#what-surprise-changes)

- [ ] **26 · Diversify self-play openings.** Compare uniformly random placements with openings sampled from the network policy. Separately test playing alternative branches to completion, using each branch’s own result and ownership labels. Keep related branches together when splitting training and validation data. [Openings](AI_Review.md#starting-partway-through-play) · [Forks](AI_Review.md#forks-side-searches-and-reanalysis)

- [ ] **27 · Test additional auxiliary predictions.** Alongside the existing ownership and temporal predictions, test score margin and the opponent’s next move distribution one at a time. Keep the search objective fixed so the comparison measures how these extra training signals affect play. [Prediction targets](AI_Review.md#whose-result-and-which-objective) · [Policy targets](AI_Review.md#six-policy-predictions-from-two-stored-targets)

## AI implementation review

See [AI APIs](Architecture.md#ai-apis) for the current interfaces.

### Training data

- [ ] **28 · Send static board inputs once per binding.** Rust [shares the topology](src/ai/tensors.rs) internally, then [repacks it](src/ai/analysis.rs) for each uncached prediction. [TypeScript](src/ai/inference.ts) rebuilds the tensors. Cache tensors by model and resolved board, distinguishing different draws of the same Cleg program. [Goes board inputs](https://github.com/PratherConid/Goes/blob/d6cc22a938b42d8e6c9257def534f68a9b5e13b1/ai/include/model/model_output.h#L32-L41)

- [ ] **29 · Stream replay features in bounded chunks.** [Replay](src/ai/runner/replay.rs) holds each game's reconstructed observations until it verifies the terminal result. The [feature cache](src/ai/runner/training/data/features.rs) then serializes the entire game in memory. Stream typed blocks to a temporary file and publish it only after verification. Preserve shared topology and decision boundaries. [KataGo's bounded writer](https://github.com/lightvector/KataGo/blob/d91ea855110dae533f0aada947b2b7d78cc8a4e1/cpp/dataio/trainingwrite.cpp#L1060-L1085)

### Run storage and recovery

- [ ] **30 · Resolve the project root once at runtime.** [Record output](src/ai/runner/mod.rs), [Python worker startup](src/ai/runner/python/pipe.rs) and [Cleg fonts](src/engine/generated.rs) use Cargo's build-time directory. [Python](training/runtime.py) uses the running source tree. A runner built in another checkout can reject valid output paths in the current one. Pass a validated project context to the runner and resolve outputs, scripts and assets against it. Keep the repository-only write rule and reject escaping paths.

- [ ] **31 · Separate exact reproduction from compatible continuation.** [Resume](src/ai/runner/training/run.rs) demands the same device, runner binary, libraries and a [digest of every Rust source, chess move file and Cleg font](src/ai/runner/training/identity.rs). Unrelated game changes can block resume. Retain strict reproduction as an option. For compatible continuation, verify the game, encoder, targets, optimizer and saved state, record differences and start a new lineage if necessary. [Goes checks game and model compatibility](https://github.com/PratherConid/Goes/blob/d6cc22a938b42d8e6c9257def534f68a9b5e13b1/ai/src/train.cpp#L785-L801) and restores optimizer state. A warm start in Boards discards it.

### Interactive AI

- [ ] **32 · Recover online AI turns when no engine returns a move.** [ServerAgents](src/server/agents.ts) already tries built-in MCTS once after an external engine failure and [records successful fallback turns](test/external-engines.test.ts). If a native search or the fallback fails, the scheduler logs the error and the match can stall until the next room commit. Add bounded retries for transient failures and show players a persistent error if recovery fails. Reload the request for each retry and preserve the [revision, seat and clock checks](src/server/room.ts). Cover both failure paths in the [online tests](test/ai-online.test.ts), including recovery after restart.

## Architecture review

Use [one source of truth](Readme.md#boards) across [modules](Architecture.md#repository-layout-and-interfaces) and [input methods](Architecture.md#ui-design-principles). Keep validation at each trust boundary. A rule change should require editing its owner once, with each caller using the same decision.

- [ ] **33 · Preserve one identity for each imported game.** When a saved tree lacks a lineage ID, [MatchSession](src/match/session.ts#L29) generates a random one. [Training](src/ai/runner/recipes.rs#L112-L123) defaults to a digest of the setup, tree and rules version. The import route can change which records stay together in a [validation split](src/ai/runner/training/data/mod.rs). Use the same fallback for imports, preserve explicit IDs and assign fresh IDs only to new games.

- [ ] **34 · Bind each run to live play or a variation.** Playing a variation can revisit the live node. [Random play](src/match/self-play.ts#L19), [browser AI](src/web/ai-controller.ts#L149) and [terminal AI](src/cli.ts#L73) track that distinction separately. Clock budgeting and submission check it again. Let the match capture the destination when a sequence starts and carry it across decisions. Use that destination for eligibility, timing and submission. Controllers still schedule work and choose moves.

- [ ] **35 · Register each native move sampler once.** Go [registers](src/games/go/ai.rs#L74) `random-no-eye-fill`, then TypeScript needs its ID in [settings](src/ai/settings.ts#L42), [types](src/ai/types.ts#L48), [worker dispatch](src/ai/native.ts#L36) and an [empty editor entry](src/web/engine-fields.ts#L33). Publish the ID and label together in the game registration, as Go does for evaluators. Use one typed sampling operation for these registrations and keep each sampler visible as its own Algorithm option.

- [ ] **36 · Keep remote analysis tied to its connection.** The [lobby](src/web/lobby.ts#L75) owns the tab’s session, but [discovery](src/web/inference.ts#L14) and [analysis](src/web/inference.ts#L45) restore separate clients from optional browser storage. Pass the active client to both so they work when storage is unavailable and follow account changes. Keep using the [response’s server ID](src/web/ai-search.ts#L55) when caching a report.

- [ ] **37 · Let the board and AI panel read the same analysis.** [AI progress](src/web/ai-controller.ts#L168) triggers a [full playroom render](src/web/playroom.ts#L332-L339). The board reads the [panel’s last displayed report](src/web/ai-panel.ts#L74), so the panel must render first. Take one controller snapshot before rendering either view. Give it to both and update only the regions whose inputs changed. Leave unrelated controls, focus and drafts intact.

- [ ] **38 · Make `--past-action` available to all games.** Generalize [Go’s action history](training/Readme.md#go-action-history) so every game’s neural encoder can use `--past-action N` or `encoderOptions.pastAction`. Read the latest N [serialized actions](Architecture.md#serialized-actions) from the active branch and current draft, including every forced Finish. Encode vertex selections in vertex channels and each game’s extra actions in global channels.
