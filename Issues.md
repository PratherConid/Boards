# Boards open issues

## Goes feature checklist

Prioritize setup, position review and switching between games before further game generalizations.

### Game setup

- [ ] **01 · Choose a complete Goes preset in New game.** Label the exact Goes presets and load the board, turn order, limits and komi together. Include 10 Coin Go and 10 Friend Go. Goes gives every seat zero komi in standard and three-player Go. Keep the Boards defaults of `[0, 7.5]` and `[0, 3, 6]` available separately. [Goes presets](../Goes/public/game_presets/) · [Boards presets](src/games/go/presets.ts)

- [ ] **02 · Save, edit and reuse a setup.** Let players save the board and rules together, reopen them in **New game**, and start a fresh local or online match. Test that editing a saved spatial preset leaves the original board reproducible. [Goes records](../Goes/shared/gameConfig.ts#L135) · [Boards setup](src/games/go/web/setup.ts)

- [ ] **03 · Consult Cleg help while editing.** Give players access to Goes’ reference for constructors, modifiers, selectors, and built-in functions from the Board Constructor. Keep their draft intact while they check a function’s arguments. [Goes reference](../Goes/src/renderer.ts#L1903) · [Boards constructor](src/web/setup/cleg-constructor.ts)

### Reading a Go position

- [ ] **04 · Show the full turn schedule during play.** Preview the offered colors before a player selects a vertex. In **Control → Game**, show the repeating seat order, protected and friendly colors for each turn, and which players score for each color. Boards currently shows the cycle length. [Goes turn display](../Goes/src/sidePanel.ts#L352) · [Boards settings](src/games/go/config.rs)

- [ ] **05 · Track stone counts and placement limits.** For the position being reviewed, show stones on the board and territory by color alongside scores and captures. Count placements against each player’s limit and the global limit, including stones that were later captured. [Goes status](../Goes/src/renderer.ts#L2896) · [Boards summary](src/web/playroom-view.ts)

- [ ] **06 · Toggle territory on the board.** Display the ownership computed by the Go scoring rules for the viewed position, independently of AI estimates. Leave neutral points unmarked. Test that both territory and placement counts follow the selected branch during replay. [Goes territory display](../Goes/src/renderer.ts#L1661) · [Boards scoring](src/games/go/regions.rs)

### Board controls and review

- [ ] **07 · Inspect layers of a spatial board.** Add Goes’ adjustable depth fading and slice view so players can see interior vertices. Add controls for roll, numeric focus coordinates, distance, scale and field of view. [Goes depth controls](../Goes/src/renderer.ts#L3068) · [Goes roll](../Goes/src/camera.ts#L250) · [Boards camera](src/web/board/camera.ts)

## Chinese chess

- [ ] **08 · Handle perpetual check (长将) and perpetual chase (长捉).** Boards currently applies the ordinary Chess repetition rules to Xiangqi. Choose and document a rules standard, then use the move history on the active branch to distinguish repeated checks and chases from ordinary repetition. Cover one-sided and mutual cases, mixed check and chase sequences, and ordinary Chess repetition in tests. [Chess adjudication](src/games/chess/adjudication.rs) · [Xiangqi tests](test/xiangqi.test.ts)

## AI search and training

See the [AI implementation review](#ai-implementation-review) for code structure and correctness issues. Keep AI tests and benchmarks on this laptop within the [15-worker total](Architecture.md#contract-checks), including nested threads.

- [ ] **09 · Test parallel search within one game.** Compare the current single-threaded search with workers sharing a tree and using virtual loss to discourage duplicate exploration. Measure playing strength at equal time as well as throughput. [Search](src/ai/search.rs)

- [ ] **10 · Test pruning during search.** Measure the effect of skipping moves unlikely to catch the leading move in visits before the budget runs out. Keep this experiment separate from pruning training targets. [KataGo methods](https://github.com/lightvector/KataGo/blob/d91ea855110dae533f0aada947b2b7d78cc8a4e1/docs/KataGoMethods.md)

- [ ] **11 · Compare time allocation strategies for live play.** Compare alternatives with the current share of remaining time and increment. Track playing strength and losses on time. [Live move budget](src/match/engine.ts)

- [ ] **12 · Compare value targets and search corrections.** Test score margins and pairwise rankings alongside the [existing value targets](training/Readme.md#how-training-examples-are-formed). Test additional auxiliary heads, uncertainty weighting and correction of systematic errors in subtree values separately. [Existing losses](training/batches.py)

- [ ] **13 · Extend neural training beyond Go and Othello.** Reuse the [training loop](training/Readme.md) and [neural interface](Architecture.md#neural-evaluation). Give each game its own observation, action mapping, utility decoding and configuration match. Verify a replay, batched evaluation and exported model on the cases below.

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

- [ ] **18 · Explain what a Boards checkpoint covers.** The [MCTS picker](src/web/mcts-fields.ts) lists compatible checkpoints by filename and short ID. Show why a model matches the current setup or why an imported model was filtered out. Reuse the [compatibility checks](src/ai/evaluators.ts) for rules, board programs and CNN embeddings. Distinguish training sources from accepted alternatives in [exported metadata](src/ai/model.rs) and show the selected model’s training and evaluation details. [Model discovery](Architecture.md#model-discovery-and-the-ui)
  - For model authors, extend the [feature description](src/ai/model.rs) beyond ordered channel names. Include units, normalization, valid ranges and how the encoder represents missing values.

- [ ] **19 · Support multiplayer evaluation and promotion.** Extend [paired evaluation](training/evaluate.py) and promotion to games with more than two seats. Rotate players evenly across seats on the same setup and opening, record each lineup and account for shared wins.

- [ ] **20 · Check board families separately before promotion.** [Promotion](training/promotion.py) currently checks the combined score for each opponent and budget. Allow explicit family thresholds and independent final holdouts. Report latency, peak memory and throughput alongside the [per-family scores](training/evaluate.py).

- [ ] **21 · Improve validation splits and sampling reports.** Extend [topology grouping](src/ai/runner/topology.rs) beyond transposed rectangles using game-defined equivalences. Distinguish unseen games, seeds, boards and families. Compare requested quotas with the [observed game counts](training/dataset.py) and report effective weights, rejected inputs and time by family. Compare strength per training hour as well as retained examples per second.

### Training experiments

- [ ] **22 · Evaluate the effect of Go history depth.** Compare [configurable occupancy depths](training/Readme.md#go-occupancy-history) and full-history models under forced-pass-only superko. [Goes requires a history-aware Transformer](https://github.com/PratherConid/Goes/blob/ade2f858879f2aa22bf4f957d3133a77f6f62657/ai/src/train.cpp#L322-L329) for that pass rule. Use the [five-vertex counterexample](Architecture.md#go-observations-and-history) and keep exact rule history in Rust.

- [ ] **23 · Improve targets for later selections.** For choices within a move that received few visits, compare spending more search on them with reducing their weight in training. [Decision records](Architecture.md#self-play-records-and-replay)

- [ ] **24 · Compare self-play strategies on Go.** Test policy-only openings, mixed budgets, reduced search in decided positions, surprise weighting and resignation separately at comparable cost. Compare fixed and growing replay windows. [Sampling and validation](training/Readme.md#sampling-and-validation)

- [ ] **25 · Extend augmentation beyond Go grid orientations.** Let games define valid transformations for observations, histories, rules, seat assignments, selections, legal actions and labels. Keep transformed examples in the original validation group. [Current augmentation](training/Readme.md#training-orientations)

- [ ] **26 · Improve run diagnostics.** Record where each run stopped and resumed. Before optimization, report accepted and rejected retraining inputs by source and explain each rejection. [Collection](training/collection.py) · [Run state](training/run_state.py)

**Future game types.** Hidden information and simultaneous decisions need explicit player observation and decision interfaces. Never expose hidden state to the acting player's evaluator.

**Graph search remains deferred.** Keep statistics separate for each path. Reconsider sharing nodes only if measurements show substantial repeated work after prediction caching and subtree reuse. [Search tree](Architecture.md#search-tree)

## Optional Goes features

- [ ] **14 · Offer color themes** for the board and interface while preserving the stone colors defined by the game.
- [ ] **15 · Show position thumbnails** in the history panel.
- [ ] **16 · Support additional Goes command aliases** where they map to existing Boards commands. [Goes commands](../Goes/src/renderer.ts#L1800) · [Boards commands](src/core/commands.ts)
- [ ] **17 · Allow automatic play of forced moves in local Go.** Offer an opt-in setting to play the sole legal placement or pass when none is available. [Goes behavior](../Goes/src/renderer.ts#L1615)

## AI implementation review

The remaining items came from the review of `5b3bf93`. See [AI APIs](Architecture.md#ai-apis) for the current interfaces and [AI search and training](#ai-search-and-training) for the research backlog.

### Training data

- [ ] **28 · Send static board inputs once per binding.** Rust [shares the topology](src/ai/tensors.rs) internally, then [repacks it](src/ai/analysis.rs) for each uncached prediction. [TypeScript](src/ai/inference.ts) rebuilds the tensors. Cache tensors by model and resolved board, distinguishing different draws of the same Cleg program. [Goes board inputs](https://github.com/PratherConid/Goes/blob/d6cc22a938b42d8e6c9257def534f68a9b5e13b1/ai/include/model/model_output.h#L32-L41)

- [ ] **29 · Stream replay features in bounded chunks.** [Replay](src/ai/runner/replay.rs) accumulates a game's observations as JSON. [Python](training/native.py) parses the whole line before [packing arrays](training/examples.py). Stream typed blocks to a temporary feature file, publish after terminal validation and store topology once. [KataGo's bounded writer](https://github.com/lightvector/KataGo/blob/d91ea855110dae533f0aada947b2b7d78cc8a4e1/cpp/dataio/trainingwrite.cpp#L1060-L1085)

### Run storage and recovery

- [ ] **30 · Resolve the project root once at runtime.** [Record output](src/ai/runner/mod.rs), [Python worker startup](src/ai/runner/python.rs) and [Cleg fonts](src/engine/generated.rs) use Cargo's build-time directory. [Python](training/runtime.py) uses the running source tree. A runner built in another checkout can reject valid output paths in the current one. Pass a validated project context to the runner and resolve outputs, scripts and assets against it. Keep the repository-only write rule and reject escaping paths.

- [ ] **31 · Separate exact reproduction from compatible continuation.** [Resume](training/run_state.py) demands the same device, runner binary, libraries and a [digest of every Rust source, chess move file and Cleg font](training/settings.py). Unrelated game changes can block resume. Retain strict reproduction as an option. For compatible continuation, verify the game, encoder, targets, optimizer and saved state, record differences and start a new lineage if necessary. [Goes checks game and model compatibility](https://github.com/PratherConid/Goes/blob/d6cc22a938b42d8e6c9257def534f68a9b5e13b1/ai/src/train.cpp#L785-L801) and restores optimizer state. A warm start in Boards discards it.

### Interactive AI

- [ ] **32 · Avoid duplicate replay in native server analysis.** The [review worker](src/server/ai-worker.ts) validates the branch in a fresh game, then [native MCTS and samplers](src/ai/native.ts) replay it again. Search the validated position directly or combine validation and search in one native operation. Preserve actor and chance checks, isolation between callers and the separate worker for live seats. [External engines](Architecture.md#external-engines) still need the validated branch to reconstruct their own position.

- [ ] **33 · Recover online AI turns when no engine returns a move.** [ServerAgents](src/server/agents.ts) already tries built-in MCTS once after an external engine failure and [records successful fallback turns](test/external-engines.test.ts). If a native search or the fallback fails, the scheduler logs the error and the match can stall until the next room commit. Add bounded retries for transient failures and show players a persistent error if recovery fails. Reload the request for each retry and preserve the [revision, seat and clock checks](src/server/matches.ts). Cover both failure paths in the [online tests](test/ai-online.test.ts), including recovery after restart.

## Go network playing strength

These priorities reflect how directly each issue could affect play. The [self-play review](AI_Review.md) did not measure win-rate gains. Compare one change at a time at equal training cost, using fresh paired openings and the same search budget for both players.

Item 42 expands the Go experiments in [item 12](#ai-search-and-training). Items 38–41 expand [item 24](#training-experiments).

### Highest priority

- [ ] **36 · Test what the graph network and CNN can distinguish.** On an empty 9×9 board, the three-layer graph network gives the same policy logit to all nine central intersections. Test whether deeper message passing or counts of vertices at different distances resolve this limitation. Compare wider and deeper versions of both starter networks at equal cost. [Network architecture](AI_Review.md#where-features-mix)

- [ ] **37 · Check value head initialization.** With seed 2301, the untrained Go graph network predicted about +0.87 for the second seat on three different opening boards. Compare smaller output weights and zero biases across seeds. Check initial predictions, gradients and early learning while keeping the first self-play collection uniform. [Initialization measurements](AI_Review.md#initial-scale-matters-before-the-first-update)

### Second priority

- [ ] **38 · Compare replay sampling and window sizes.** Sampling games uniformly gives each decision in a short game more weight. Compare this with uniform decision sampling within each board family. Separately test the starters’ 128-game window against a growing window based on unique decisions. [Replay sampling](AI_Review.md#how-a-decision-gets-into-a-batch) · [Window size](AI_Review.md#how-long-examples-survive)

- [ ] **39 · Isolate the effect of cheap searches on later targets.** Self-play now starts every search with fresh visits, disables exploration noise on cheap turns and uses their values in earlier temporal targets. In a future long training study, isolate the effect of cheap search quality on those labels. [Self-play exploration](training/Readme.md#self-play-exploration)

- [ ] **40 · Test surprise weighting during self-play.** The current option reweights examples during training. Cheap searches have saved values and path counts but no policy rows. Investigate whether including unusually informative cheap turns improves learning. Check value calibration on an unbiased sample. [Surprise weighting](AI_Review.md#what-surprise-changes)

- [ ] **41 · Diversify self-play openings.** Compare uniformly random placements with openings sampled from the network policy. Separately test playing alternative branches to completion, using each branch’s own result and ownership labels. Keep related branches together when splitting training and validation data. [Openings](AI_Review.md#starting-partway-through-play) · [Forks](AI_Review.md#forks-side-searches-and-reanalysis)

- [ ] **42 · Test additional auxiliary predictions.** Alongside the existing ownership and temporal predictions, test score margin and the opponent’s next move distribution one at a time. Keep the search objective fixed so the comparison measures how these extra training signals affect play. [Prediction targets](AI_Review.md#whose-result-and-which-objective) · [Policy targets](AI_Review.md#six-policy-predictions-from-two-stored-targets)

## Architecture review

Use [one source of truth](Readme.md#boards) across [modules](Architecture.md#repository-layout-and-interfaces) and [input methods](Architecture.md#ui-design-principles). Keep validation at each trust boundary. A rule change should require editing its owner once, with each caller using the same decision.

### First priority

- [ ] **47 · Publish the viewer’s allowed actions from the match.** The [online panel](src/web/online-panel.ts#L74) uses names and seats to decide who can join, invite players or withdraw an offer. [RemoteMatch](src/web/network.ts#L51) uses resignable seats to decide who can play or request a rewind. Extend the [room’s viewer status](src/server/room.ts#L157) with allowed actions and eligible seats. Recompute permissions on each server request using that same policy. The client adds connection, review and busy-state checks.

- [ ] **48 · Make room operations own their side effects.** [Joining a seat](src/server/seating.ts#L35) changes slots and revisions, then [the caller](src/server/matches.ts#L160) must check whether to start play. [Rewind handlers](src/server/match-mutation.ts#L82) coordinate offers, clocks and revisions manually. Encapsulate each command’s state changes in one room operation. After separate authorization, send human and engine moves through one [submission](src/match/session.ts#L113) that reports either a move or a timeout. That removes duplicate clock checks on submission.

- [ ] **49 · Carry one search plan from configuration through replay.** Python [turns settings into flags](training/native.py#L117) and [reconstructs the expected plan](training/options.py#L75). [Rust](src/ai/runner/record.rs#L176) rebuilds it. To decide whether games share a board seed, [play](src/ai/runner/streams.rs#L16) checks for an opponent and [replay audits](src/ai/runner/regenerate.rs#L7) count teachers. Define explicit self-play and paired-match variants of one serializable plan. Let Python send the plan directly. Have Rust validate, execute and record it for both command lines.

### Next priority

- [ ] **51 · Preserve one identity for each imported game.** When a saved tree lacks a lineage ID, [MatchSession](src/match/session.ts#L23) generates a random one. [Training](src/ai/runner/recipes.rs#L100) defaults to a digest of the setup, tree and rules version. The import route can change which records stay together in a [validation split](training/dataset.py#L38). Use the same fallback for imports, preserve explicit IDs and assign fresh IDs only to new games.

- [ ] **52 · Let the match store own the transaction.** [Saving](src/server/match-store.ts#L57) relies on a previous load leaving the persisted node count in a cache. [Matches](src/server/matches.ts#L115) manages the transaction, [SQL for duplicate requests](src/server/matches.ts#L223) and cache recovery. Expose a store operation that captures the starting node count, applies a change, commits new nodes and the request result together and handles rollback. Publish updates after commit.

- [ ] **53 · Define each online operation once.** The [server](src/server/api.ts#L106) lists match actions in a route pattern and switches on them again. The [client](src/web/network.ts#L155) independently supplies action strings, arbitrary bodies and a [caller-chosen reply type](src/web/online-client.ts#L45). Define each action’s method, path, payload and response in the shared match protocol. Derive routing, input validation and typed client calls from those definitions.

- [ ] **54 · Define typed game views at the rules boundary.** [Rust](src/engine/game.rs#L117) builds JSON that games patch by field name. Extra metadata can [overwrite shared fields](src/engine/game.rs#L67). [TypeScript](src/core/rules.ts#L15) separately defines the view and allowed result kinds. Define piece, position and result types once, keep game extensions separate and serialize at the engine boundary. Derive the host types from the same contract.

- [ ] **55 · Let move input own completion and passing.** The [terminal](src/cli.ts#L153) and [playroom](src/web/playroom.ts#L242) both decide when a selection automatically completes a move. Both test the English label `Pass` to allow passing. Expose the meaning of Finish alongside its [action ID](src/engine/moves.rs#L130) and share one selection step between hosts.

- [ ] **56 · Bind each run to live play or a variation.** Playing a variation can revisit the live node. [Random play](src/match/self-play.ts#L16), [browser AI](src/web/ai-controller.ts#L145) and [terminal AI](src/cli.ts#L73) track that distinction separately. Clock budgeting and submission check it again. Let the match capture the destination when a sequence starts and carry it across decisions. Use that destination for eligibility, timing and submission. Controllers still schedule work and choose moves.

- [ ] **57 · Register each native move sampler once.** Go [registers](src/games/go/ai.rs#L107) `random-no-eye-fill`, then TypeScript needs its ID in [settings](src/ai/settings.ts#L38), [types](src/ai/types.ts#L50), [worker dispatch](src/ai/native.ts#L36) and an [empty editor entry](src/web/engine-fields.ts#L34). Publish the ID and label together in the game registration, as Go does for evaluators. Use one typed sampling operation for these registrations and keep each sampler visible as its own Algorithm option.

- [ ] **58 · Use algorithm capabilities across all input methods.** [GTP controls](src/games/go/web/gtp-fields.ts#L23) and [validation](src/games/go/gtp/settings.ts#L35) repeat the prerequisites for Monte Carlo settings. Accepting a visit count from `ai` or `analyze` depends on a field’s disabled state. For unsupported partial moves, the [AI panel](src/web/ai-panel.ts#L128) disables analysis while [commands](src/web/command-bar.ts#L47) can reach the [engine adapter](src/games/go/gtp/turn.ts#L26). Have each algorithm report active settings and allowed operations for the selected engine and draft. Reuse that policy in controls, commands and server checks.

- [ ] **59 · Keep remote analysis tied to its connection.** The [lobby](src/web/lobby.ts#L76) owns the tab’s session. [Inference](src/web/inference.ts#L40) restores another client from optional browser storage, then separates each [report](src/ai/remote.ts#L25) from the server ID it came with. [Caching](src/web/ai-search.ts#L53) reads that ID back from mutable discovery state. Pass the active client into inference and use the response’s server ID when storing the report.

- [ ] **60 · Return verified training examples grouped by decision.** [Rust replay](src/ai/runner/replay.rs#L97) knows which rows belong to each move, then exports parallel arrays. [Python](training/native.py#L145) pairs them with the original shard. [Packing](training/examples.py#L40) and [statistics](training/dataset.py#L43) must reconstruct that relationship. In the [proposed replay stream](#training-data) from item 29, group selection prefixes by decision. Pair each prefix’s features and targets with the action IDs, visits and weights. Keep root estimates optional and archive the original records.

- [ ] **61 · Commit setup results only for the current edit.** The [dialog](src/web/setup.ts#L81) checks for newer edits after awaiting `setup.read()`. [Chess](src/games/chess/web/setup.ts#L106) and [Amazons](src/games/amazons/web/setup.ts#L79) can already have changed the fields, opening choices and active draft by then. Capture inputs and seed together. Let game adapters prepare the next state without changing controls. Only the current request should update the fields, preview and Start button.

- [ ] **62 · Let the board and AI panel read the same analysis.** [AI progress](src/web/ai-controller.ts#L168) triggers a [full playroom render](src/web/playroom.ts#L334). The board reads the [panel’s last displayed report](src/web/ai-panel.ts#L70), so the panel must render first. Take one controller snapshot before rendering either view. Give it to both and update only the regions whose inputs changed. Leave unrelated controls, focus and drafts intact.

- [ ] **63 · Use one explicit mapping for SGF rule profiles.** The [reader](src/games/go/sgf.ts#L78) infers scoring, suicide and ko from fragments of the free-text rules tag. The [writer](src/games/go/sgf-export.ts#L23) has its own reverse mapping. Define supported profiles, canonical names and exact normalized aliases together. Keep a documented default for a missing tag and report unrecognized values.
