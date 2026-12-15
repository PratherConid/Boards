# Boards open issues

## Goes feature checklist

[Roadmap priorities](Roadmap.md#goes-parity-before-further-game-generalizations)

### Game setup

- [ ] **01 · Choose a complete Goes preset in New game.** Load the board and rules together, including the original komi, turn order, and limits. For example, Goes offers 10 Coin Go and 10 Friend Go, and its 19×19 Go preset gives both players zero komi. Keep the existing Boards defaults available. [Goes presets](../Goes/public/game_presets/) · [Boards rules picker](src/games/go/web/setup-fields.ts)

- [ ] **02 · Recover the Cleg program and seed from a game.** Goes records both. Boards saves the resolved graph but drops the program and seed that generated it. Retain all three so players can inspect a randomized board and reuse the setup. Keep drawing a fresh seed for each new game. [Goes records](../Goes/shared/gameConfig.ts#L135) · [Boards setup](src/games/go/web/setup.ts)

- [ ] **03 · Consult Cleg help while editing.** Give players access to Goes’ reference for constructors, modifiers, selectors, and built-in functions from the Board Constructor. Keep their draft intact while they check a function’s arguments. [Goes reference](../Goes/src/renderer.ts#L1903) · [Boards constructor](src/web/setup/cleg-constructor.ts)

### Reading a Go position

- [ ] **04 · Show the full turn schedule during play.** Preview the offered colors before a player selects a vertex. In Game details, show the repeating seat order, protected and friendly colors for each turn, and which players score for each color. Boards currently shows the cycle length. [Goes turn display](../Goes/src/sidePanel.ts#L352) · [Boards settings](src/games/go/config.rs)

- [ ] **05 · Track stone counts and placement limits.** For the position being reviewed, show stones on the board and territory by color alongside scores and captures. Count placements against each player’s limit and the global limit, including stones that were later captured. [Goes status](../Goes/src/renderer.ts#L2896) · [Boards summary](src/web/playroom-view.ts)

- [ ] **06 · Toggle territory on the board.** Boards already computes ownership for each empty region. Let the player display it on the selected branch, leave neutral points unmarked, and update the overlay when stepping through history. [Goes territory display](../Goes/src/renderer.ts#L1661) · [Boards scoring](src/games/go/regions.rs)

### Board controls and review

- [ ] **07 · Inspect layers of a spatial board.** Add Goes’ adjustable depth fading and slice view so players can see interior vertices. The projection editor already works. The remaining camera controls include roll, numeric focus coordinates, distance, scale, and field of view. [Goes depth controls](../Goes/src/renderer.ts#L3068) · [Goes roll](../Goes/src/camera.ts#L250) · [Boards camera](src/web/board/camera.ts)

- [ ] **08 · Resume each game where it was left.** Switching games returns to the live node and can reset the camera. Remember the reviewed branch and node, camera pose and zoom per match in the current tab. View lock and projection matrices already persist per match. [Goes per-game state](../Goes/src/renderer.ts#L764) · [Boards game switching](src/web/playroom.ts) · [Boards camera reset](src/web/board/surface.ts)

## Chinese chess

- [ ] **09 · Handle perpetual check (长将) and perpetual chase (长捉).** Boards currently applies the ordinary Chess repetition rules to Xiangqi. Choose and document a rules standard, then use the move history on the active branch to distinguish repeated checks and chases from ordinary repetition. Cover one-sided and mutual cases, mixed check and chase sequences, and ordinary Chess repetition in tests. [Chess adjudication](src/games/chess/adjudication.rs) · [Xiangqi tests](test/xiangqi.test.ts)

## Deferred to the AI phase

Boards supports local random self-play with `s`. Local and server AI seats, on-demand engine moves, per-seat search settings, ownership estimates, visit counts, and AI training through self-play remain open. [Goes engine controls](../Goes/src/renderer.ts#L1533) · [Goes training and search](../Goes/ai/Readme.md) · [Boards AI design](Architecture.md#ai-apis)
