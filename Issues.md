# Boards open issues

## Goes feature checklist

Prioritize setup, position review and switching between games before further game generalizations.

### Game setup

- [ ] **01 · Choose a complete Goes preset in New game.** Label the exact Goes presets and load the board, turn order, limits and komi together. Include 10 Coin Go and 10 Friend Go. Goes gives every seat zero komi in standard and three-player Go. Keep the Boards defaults of `[0, 7.5]` and `[0, 3, 6]` available separately. [Goes presets](../Goes/public/game_presets/) · [Boards presets](src/games/go/presets.ts)

- [ ] **02 · Save, edit and reuse a setup.** Keep the Cleg program and seed alongside the resolved graph so a player can reproduce a recorded board. Let players save the board and rules together, reopen them in **New game**, and start a fresh local or online match. Draw a fresh seed for each new game. Test the full workflow with an edited spatial preset. [Goes records](../Goes/shared/gameConfig.ts#L135) · [Boards setup](src/games/go/web/setup.ts)

- [ ] **03 · Consult Cleg help while editing.** Give players access to Goes’ reference for constructors, modifiers, selectors, and built-in functions from the Board Constructor. Keep their draft intact while they check a function’s arguments. [Goes reference](../Goes/src/renderer.ts#L1903) · [Boards constructor](src/web/setup/cleg-constructor.ts)

### Reading a Go position

- [ ] **04 · Show the full turn schedule during play.** Preview the offered colors before a player selects a vertex. In Game details, show the repeating seat order, protected and friendly colors for each turn, and which players score for each color. Boards currently shows the cycle length. [Goes turn display](../Goes/src/sidePanel.ts#L352) · [Boards settings](src/games/go/config.rs)

- [ ] **05 · Track stone counts and placement limits.** For the position being reviewed, show stones on the board and territory by color alongside scores and captures. Count placements against each player’s limit and the global limit, including stones that were later captured. [Goes status](../Goes/src/renderer.ts#L2896) · [Boards summary](src/web/playroom-view.ts)

- [ ] **06 · Toggle territory on the board.** Display the ownership computed by the Go scoring rules for the viewed position, independently of AI estimates. Leave neutral points unmarked. Test that both territory and placement counts follow the selected branch during replay. [Goes territory display](../Goes/src/renderer.ts#L1661) · [Boards scoring](src/games/go/regions.rs)

### Board controls and review

- [ ] **07 · Inspect layers of a spatial board.** Add Goes’ adjustable depth fading and slice view so players can see interior vertices. The projection editor already works. The remaining camera controls include roll, numeric focus coordinates, distance, scale, and field of view. [Goes depth controls](../Goes/src/renderer.ts#L3068) · [Goes roll](../Goes/src/camera.ts#L250) · [Boards camera](src/web/board/camera.ts)

- [ ] **08 · Resume each game where it was left.** Switching games returns to the live node and can reset the camera. Remember the reviewed branch and node, camera pose and zoom per match in the current tab. Verify that review resumes when switching between active and archived games and after reconnecting. [Goes per-game state](../Goes/src/renderer.ts#L764) · [Boards game switching](src/web/playroom.ts) · [Boards camera reset](src/web/board/surface.ts)

## Chinese chess

- [ ] **09 · Handle perpetual check (长将) and perpetual chase (长捉).** Boards currently applies the ordinary Chess repetition rules to Xiangqi. Choose and document a rules standard, then use the move history on the active branch to distinguish repeated checks and chases from ordinary repetition. Cover one-sided and mutual cases, mixed check and chase sequences, and ordinary Chess repetition in tests. [Chess adjudication](src/games/chess/adjudication.rs) · [Xiangqi tests](test/xiangqi.test.ts)

## AI search and training

Compare changes against the [existing Othello experiments](training/Experiments.md). Keep AI tests and benchmarks on this laptop within the [15-worker total](Architecture.md#contract-checks), including nested threads.

- [ ] **10 · Test parallel search within one game.** Compare the current single-threaded search with workers sharing a tree and using virtual loss to discourage duplicate exploration. Measure playing strength at equal time as well as throughput. [Search](src/ai/search.rs)

- [ ] **11 · Test pruning during search.** Measure the effect of skipping moves unlikely to catch the leading move in visits before the budget runs out. Keep this experiment separate from pruning training targets. [KataGo methods](../KataGo/docs/KataGoMethods.md)

- [ ] **12 · Compare time allocation strategies for live play.** Compare alternatives with the current share of remaining time and increment. Track playing strength and losses on time. [Live move budget](src/ai/protocol.ts)

- [ ] **13 · Evaluate three changes independently.** Test game-specific auxiliary predictions, uncertainty weighting and correction of systematic errors in subtree values. [Evaluation and training](Architecture.md#evaluation-and-training)

- [ ] **14 · Extend neural training beyond Othello.** Add feature encoders and trainers for more games where experiments justify them. [Training guide](training/Readme.md)

**Graph search remains deferred.** Keep statistics separate for each path. Reconsider sharing nodes only if measurements show substantial repeated work after prediction caching and subtree reuse. [Search tree](Architecture.md#search-tree)

## Optional Goes features

- [ ] **15 · Offer color themes** for the board and interface while preserving the stone colors defined by the game.
- [ ] **16 · Show position thumbnails** in the history panel.
- [ ] **17 · Support additional Goes command aliases** where they map to existing Boards commands. [Goes commands](../Goes/src/renderer.ts#L1800) · [Boards commands](src/core/commands.ts)
- [ ] **18 · Allow automatic play of forced moves in local Go.** Offer an opt-in setting to play the sole legal placement or pass when none is available. [Goes behavior](../Goes/src/renderer.ts#L1615)
