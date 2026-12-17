# Boards open issues

## Goes feature checklist

Prioritize setup, position review and switching between games before further game generalizations.

### Game setup

- [ ] **01 · Choose a complete Goes preset in New game.** Label the exact Goes presets and load the board, turn order, limits and komi together. Include 10 Coin Go and 10 Friend Go. Goes gives every seat zero komi in standard and three-player Go. Keep the Boards defaults of `[0, 7.5]` and `[0, 3, 6]` available separately. [Goes presets](../Goes/public/game_presets/) · [Boards presets](src/games/go/presets.ts)

- [ ] **02 · Save, edit and reuse a setup.** Keep the Cleg program and seed alongside the resolved graph so a player can reproduce a recorded board. Let players save the board and rules together, reopen them in **New game**, and start a fresh local or online match. Draw a fresh seed for each new game. Test the full workflow with an edited spatial preset. [Goes records](../Goes/shared/gameConfig.ts#L135) · [Boards setup](src/games/go/web/setup.ts)

- [ ] **03 · Consult Cleg help while editing.** Give players access to Goes’ reference for constructors, modifiers, selectors, and built-in functions from the Board Constructor. Keep their draft intact while they check a function’s arguments. [Goes reference](../Goes/src/renderer.ts#L1903) · [Boards constructor](src/web/setup/cleg-constructor.ts)

### Reading a Go position

- [ ] **04 · Show the full turn schedule during play.** Preview the offered colors before a player selects a vertex. In **Control → Game**, show the repeating seat order, protected and friendly colors for each turn, and which players score for each color. Boards currently shows the cycle length. [Goes turn display](../Goes/src/sidePanel.ts#L352) · [Boards settings](src/games/go/config.rs)

- [ ] **05 · Track stone counts and placement limits.** For the position being reviewed, show stones on the board and territory by color alongside scores and captures. Count placements against each player’s limit and the global limit, including stones that were later captured. [Goes status](../Goes/src/renderer.ts#L2896) · [Boards summary](src/web/playroom-view.ts)

- [ ] **06 · Toggle territory on the board.** Display the ownership computed by the Go scoring rules for the viewed position, independently of AI estimates. Leave neutral points unmarked. Test that both territory and placement counts follow the selected branch during replay. [Goes territory display](../Goes/src/renderer.ts#L1661) · [Boards scoring](src/games/go/regions.rs)

### Board controls and review

- [ ] **07 · Inspect layers of a spatial board.** Add Goes’ adjustable depth fading and slice view so players can see interior vertices. The projection editor already works. The remaining camera controls include roll, numeric focus coordinates, distance, scale, and field of view. [Goes depth controls](../Goes/src/renderer.ts#L3068) · [Goes roll](../Goes/src/camera.ts#L250) · [Boards camera](src/web/board/camera.ts)

## Chinese chess

- [ ] **08 · Handle perpetual check (长将) and perpetual chase (长捉).** Boards currently applies the ordinary Chess repetition rules to Xiangqi. Choose and document a rules standard, then use the move history on the active branch to distinguish repeated checks and chases from ordinary repetition. Cover one-sided and mutual cases, mixed check and chase sequences, and ordinary Chess repetition in tests. [Chess adjudication](src/games/chess/adjudication.rs) · [Xiangqi tests](test/xiangqi.test.ts)

## AI search and training

Compare against the [Go and Othello results](training/Experiments.md). Keep AI tests and benchmarks on this laptop within the [15-worker total](Architecture.md#contract-checks), including nested threads.

- [ ] **09 · Test parallel search within one game.** Compare the current single-threaded search with workers sharing a tree and using virtual loss to discourage duplicate exploration. Measure playing strength at equal time as well as throughput. [Search](src/ai/search.rs)

- [ ] **10 · Test pruning during search.** Measure the effect of skipping moves unlikely to catch the leading move in visits before the budget runs out. Keep this experiment separate from pruning training targets. [KataGo methods](https://github.com/lightvector/KataGo/blob/d91ea855110dae533f0aada947b2b7d78cc8a4e1/docs/KataGoMethods.md)

- [ ] **11 · Compare time allocation strategies for live play.** Compare alternatives with the current share of remaining time and increment. Track playing strength and losses on time. [Live move budget](src/ai/protocol.ts)

- [ ] **12 · Compare value targets and search corrections.** Test score margins, pairwise rankings and [estimates at different horizons](https://github.com/PratherConid/Goes/blob/515d8d00ff6efa280737ee9cd841b2baeb34ecd7/ai/src/training/self_play.cpp#L123-L149) against terminal seat utilities. Save intermediate estimates if needed and count horizons in played decisions. Test additional auxiliary heads, uncertainty weighting and correction of systematic errors in subtree values separately. [Existing losses](training/batches.py)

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

- [ ] **18 · Explain what a model covers.** Distinguish training sources from accepted alternatives in exported metadata. Show the active model, why it matches or fails, and available training and evaluation details in one place. Keep private paths and weights off the server catalog. [Picker](src/web/checkpoint-picker.ts) · [Model matching](Architecture.md#model-discovery-and-the-ui)
  - For model authors, extend the [feature description](src/ai/model.rs) beyond ordered channel names. Include units, normalization, valid ranges and how the encoder represents missing values.

- [ ] **19 · Support multiplayer evaluation and promotion.** Training already supports more than two Go seats. Extend [paired evaluation](training/evaluate.py) with balanced seat rotations on a common setup and opening, recorded lineups and scoring for shared wins. Preserve the current two-seat results.

- [ ] **20 · Check board families separately before promotion.** [Promotion](training/promotion.py) currently checks the combined score for each opponent and budget. Allow explicit family thresholds and independent final holdouts. A lattice CNN scored 50% overall while losing [all 24 games on one board](training/Experiments.md#independent-games). Report uncertainty, seat bias, latency, peak memory and throughput alongside strength.

- [ ] **21 · Improve validation splits and sampling reports.** Extend [topology grouping](src/ai/runner/topology.rs) beyond transposed rectangles using game-defined equivalences. Distinguish unseen games, seeds, boards and families. Report requested and realized quotas, effective weights, rejected inputs and time by family. Compare strength per training hour as well as retained examples per second.

### Training experiments

- [ ] **22 · Test longer Go history.** Compare longer or recurrent observations with the current two previous occupancies, especially under forced-pass-only superko. [Goes requires a history-aware Transformer](https://github.com/PratherConid/Goes/blob/515d8d00ff6efa280737ee9cd841b2baeb34ecd7/ai/src/train.cpp#L312-L317) for that pass rule. Use the [five-vertex counterexample](Architecture.md#go-observations-and-history) and keep exact rule history in Rust.

- [ ] **23 · Improve targets for later selections.** Track visit counts at each choice within a move. Compare giving weakly sampled prefixes extra search with downweighting them. Preserve the distinction between the move sampling distribution and the training target. [Decision records](Architecture.md#self-play-records-and-replay)

- [ ] **24 · Compare self-play strategies on Go.** Test policy-only openings, mixed budgets, reduced search in decided positions, surprise weighting and resignation separately at comparable cost. Preserve sampled limits and exclude unfinished ownership labels. Compare fixed and growing replay windows. [Sampling measurements](training/Readme.md#game-quotas-and-training-examples)

- [ ] **25 · Extend augmentation beyond Go grid orientations.** Let games define valid transformations for observations, histories, rules, seat assignments, selections, legal actions and labels. Keep transformed examples in the original validation group. [Current augmentation](training/Readme.md#training-orientations)

- [ ] **26 · Improve run diagnostics.** Record changes to worker counts, batch sizes and stopping points on resume. Report accepted and rejected retraining inputs by source and reason before optimization. Keep failed imports separate from self-play. [Collection](training/collection.py) · [Run state](training/run_state.py)

**Future game types.** Hidden information and simultaneous decisions need explicit player observation and decision interfaces. Never expose hidden state to the acting player's evaluator.

**Graph search remains deferred.** Keep statistics separate for each path. Reconsider sharing nodes only if measurements show substantial repeated work after prediction caching and subtree reuse. [Search tree](Architecture.md#search-tree)

## Optional Goes features

- [ ] **14 · Offer color themes** for the board and interface while preserving the stone colors defined by the game.
- [ ] **15 · Show position thumbnails** in the history panel.
- [ ] **16 · Support additional Goes command aliases** where they map to existing Boards commands. [Goes commands](../Goes/src/renderer.ts#L1800) · [Boards commands](src/core/commands.ts)
- [ ] **17 · Allow automatic play of forced moves in local Go.** Offer an opt-in setting to play the sole legal placement or pass when none is available. [Goes behavior](../Goes/src/renderer.ts#L1615)
