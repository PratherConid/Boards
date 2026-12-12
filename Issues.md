# Boards code quality issues

## Generalized Go · GoAlgoState

- [x] Store a compact, immutable [`GoAlgoState`](src/games/go/algo.rs) in every [Go position](src/games/go/mod.rs). Share the fixed board graph across positions. Track occupancy, the group at each occupied vertex, and each connected same-color group's members and distinct empty liberties. Update affected groups incrementally and share unchanged data across branches where practical.
- [x] Implement `raw_place` to return a new state with a stone on an empty vertex. Merge adjacent groups of that color and update neighboring liberties. Allow groups to have zero liberties until capture resolution.
- [x] Implement `capture` to remove all eligible groups with zero liberties simultaneously. Return the new state and the captured stones with their vertices and colors. Restore liberties along the removed groups' boundaries.
- [x] Expose occupancy, group and liberty queries. Compose an ordinary Go placement by calling `raw_place`, capturing the opponent's groups, then checking the placed stone's group for a liberty. Verify that trying a move leaves the parent and sibling positions unchanged.
- [x] Store legal placements and pass availability on each position. Use [exact repetition IDs](src/games/go/history.rs) and branch-local history for ko and superko without storing hypothetical successor boards.

The [rules layer](src/games/go/movement.rs) derives friendly liberties from each group's occupied boundary. Quantum Go uses the same board mechanics. [Design](Architecture.md#generalized-go-positions) · [Regression tests](src/games/go/tests.rs)

## Repository review

These findings come from the repository review at `4d1c818`. Unchecked items remain open. [Code quality guidelines](Roadmap.md#code-quality) · [Module boundaries](Architecture.md#module-boundaries)

## Medium-priority bugs

- [x] **01 · Local clocks stay stopped after rewinding a finished game.** In timed Chess, play e4, agree to a draw, rewind to e4, and play e5. The clock still has no running seat or deadline. Restart the local clock when a rewind restores a playable position. Check that online clocks stay paused during a pending vote. [Clock transitions](src/match/session.ts#L136) · [Local rewind](src/web/match-access.ts#L48)

- [x] **02 · Chat drafts cross rooms and accounts.** Type a message in room A, then open room B or switch accounts. The same textarea retains the draft and sends it to the active room. A delayed response can also clear an identical draft in another room. Scope the draft and pending send to the room and account, and check ownership before clearing the field. [Chat submission](src/web/chat-panel.ts#L25) · [Room switch](src/web/chat-panel.ts#L45)

- [x] **03 · Cylinder Chess exposes a toroidal graph.** The 8×8 graph has 128 edges because the grid constructor wraps both axes. Movement wraps only the files. Support independent wrapping by axis and check for 120 edges, including a1–h1 and excluding a1–a8. [Chess board](src/games/chess/rules.ts#L59) · [Grid constructor](src/core/topologies.ts#L11) · [Movement geometry](src/games/chess/geometry.ts#L32)

- [x] **04 · Generated Go titles can exceed the online limit.** Choose Forced-pass-only Go and the bundled `rect_19_19_nis_…` preset. With the game name left blank, setup generates an 89-character title and the server rejects it. Share the 80-character limit and shorten generated names before submission. [Go title](src/games/go/web/setup.ts#L91) · [Setup submission](src/web/setup.ts#L134) · [Server validation](src/server/matches.ts#L73)

- [x] **05 · Gomoku Swap2 accessibility labels can identify the wrong player.** Open with A1, B1, C1 and let Player 2 take Black. The accessible label for A1 still says “Player 1 stone” because the fallback treats color indices as seat indices. Supply explicit stone color labels or resolve ownership through the current seat colors. Check both color assignments. [Gomoku position](src/games/gomoku/rules.ts#L74) · [Accessible labels](src/web/board/accessibility.ts#L6)

## Large-board performance

- [ ] **06 · Camera motion updates every accessibility button each frame.** A 128×128 board triggers 32,768 CSS position assignments per frame. WebGL already handles pointer picking. Position the active control as needed and compute keyboard navigation coordinates on demand. Measure per-frame work while rotating and verify touch, pointer, and keyboard selection. The browser test currently uses these button positions to aim clicks. [Board surface](src/web/board/surface.ts#L173) · [Browser test](test/browser/page.mjs#L21)

- [x] **07 · Use sparse adjacency for Cleg face selection.** The Rust [topology module](src/core/cleg/selectors/topology.rs) enumerates triangles and quads directly from sorted neighbor sets. Fixed-seed comparisons verified the order of randomized selections. [Binding tests](test/engine.test.ts) · [Face selection tests](test/variants.test.ts)

## Smaller issues

- [x] **08 · Castling highlights differed by Chess variant.** Standard Chess and Chess960 now leave the board unmarked after castling. The rendering test covers both variants from the same starting position. [Rendering tests](test/board-rendering.test.ts)
- [x] **09 · Use the server clock for match records.** Chat timestamps, rate limits, match ordering, and deadlines now use the same injected clock. [Chat](src/server/room-records.ts) · [Store](src/server/match-store.ts) · [Record tests](test/online-records.test.ts)
- [x] **10 · Remove two unused imports.** Removed `setting` from [Chess setup](src/games/chess/web/setup.ts) and `goRules` from [variant tests](test/variants.test.ts). The project passes `npx tsc --noEmit --noUnusedLocals --noUnusedParameters`.

## Review baseline

At the reviewed revision, all 41 automated tests and the Chromium smoke test passed. All 66 bundled Cleg board programs compiled with seed 1. The stricter TypeScript check reported the two imports in issue 10. [Test commands](Readme.md#run-boards)

## Goes feature checklist

Compared Goes `515d8d0` with Boards `2d70646`. All 65 Goes board programs are in the Boards picker, and all 19 Goes game presets import successfully. The checklist tracks the gaps from that review and which ones have since been closed. [Roadmap priorities](Roadmap.md#goes-parity-before-further-game-generalizations)

### Game setup

- [ ] **11 · Choose a complete Goes preset in New game.** Load the board and rules together, including the original komi, turn order, and limits. For example, Goes offers 10 Coin Go and 10 Friend Go, and its 19×19 Go preset gives both players zero komi. Keep the existing Boards defaults available. [Goes presets](../Goes/public/game_presets/) · [Boards rules picker](src/games/go/web/setup-fields.ts)

- [ ] **12 · Recover the Cleg program and seed from a game.** Goes records both. Boards saves the resolved graph but drops the program and seed that generated it. Retain all three so players can inspect a randomized board and reuse the setup. Keep drawing a fresh seed for each new game. [Goes records](../Goes/shared/gameConfig.ts#L135) · [Boards setup](src/games/go/web/setup.ts#L88)

- [ ] **13 · Consult Cleg help while editing.** Give players access to Goes’ reference for constructors, modifiers, selectors, and built-in functions from the Board Constructor. Keep their draft intact while they check a function’s arguments. [Goes reference](../Goes/src/renderer.ts#L1903) · [Boards constructor](src/web/setup/cleg-constructor.ts)

### Reading a Go position

- [ ] **14 · Show the full turn schedule during play.** Preview the offered colors before a player selects a vertex. In Game details, show the repeating seat order, protected and friendly colors for each turn, and which players score for each color. Boards currently shows the cycle length. [Goes turn display](../Goes/src/sidePanel.ts#L352) · [Boards settings](src/games/go/rules.ts#L74)

- [ ] **15 · Track stone counts and placement limits.** For the position being reviewed, show stones on the board and territory by color alongside scores and captures. Count placements against each player’s limit and the global limit, including stones that were later captured. [Goes status](../Goes/src/renderer.ts#L2896) · [Boards summary](src/web/playroom-view.ts#L137)

- [ ] **16 · Toggle territory on the board.** Boards already computes ownership for each empty region. Let the player display it on the selected branch, leave neutral points unmarked, and update the overlay when stepping through history. [Goes territory display](../Goes/src/renderer.ts#L1661) · [Boards scoring](src/games/go/scoring.ts)

### Board controls and review

- [ ] **17 · Inspect layers of a spatial board.** Add Goes’ adjustable depth fading and slice view so players can see interior vertices. The projection editor already works. The remaining camera controls include roll, numeric focus coordinates, distance, scale, and field of view. [Goes depth controls](../Goes/src/renderer.ts#L3068) · [Goes roll](../Goes/src/camera.ts#L250) · [Boards camera](src/web/board/camera.ts)

- [ ] **18 · Page through long histories.** The main controls now jump 10 plies in either direction along the displayed branch. The remaining work is to let players page through up to 100 entries at a time in the History panel. [Goes history controls](../Goes/index.html#L814) · [Boards navigation](src/web/history.ts)

- [ ] **19 · Resume each game where it was left.** Switching games returns to the live node and can reset the camera. Remember the reviewed branch and node, camera pose, zoom, and view lock per match in the current tab, as Boards already does for projection matrices. [Goes per-game state](../Goes/src/renderer.ts#L764) · [Boards game switching](src/web/playroom.ts#L78) · [Boards camera reset](src/web/board/surface.ts#L78)

### Online play and game records

- [x] **20 · Reserve invited seats before opening a room.** Hosts can mix open seats, their own seats, and named invitations in one fixed or shuffled setup. The server resolves the whole plan before listing the room. Hosts can replace or release invitations while waiting. [Seat editor](src/web/setup/online-seats.ts) · [Server seating](src/server/seating.ts)

- [x] **21 · Let one account control multiple seats.** Accepting an invitation takes all seats reserved for that account. The server checks turn ownership, requires a seat for resignation, and counts one rewind vote per eligible account. [Match actions](src/server/match-mutation.ts) · [Resignation](src/web/resignation.ts) · [Tests](test/online-records.test.ts)

- [x] **22 · Receive updates while viewing another game.** The games list surfaces invitations, votes, turn changes, and other updates while the current board stays open. One stream per tab carries account activity and any open online game. [Events](src/server/events.ts) · [Games list](src/web/game-directory.ts) · [Browser scenario](test/browser/records.mjs)

- [x] **23 · Find finished games by account.** **My archive** pages through finished games the account played, hosted, or followed. Following a listed match preserves its place in the archive and grants no additional access. [Directory](src/server/match-directory.ts) · [Access and paging tests](test/online-records.test.ts)

- [x] **24 · Request a rewind from the live position.** The shortcut finds the position before the account’s latest voluntary move on the live line. Players can still select an earlier target. Both paths preserve the old continuation and use the same voting rules. [Branch search](src/core/game-tree.ts) · [Vote](src/server/match-mutation.ts)

- [x] **25 · Keep a chat log with each game.** Local conversations stay in the tab. Online chat survives completion and server restart. The reader can load older messages in pages of 50. [Local matches](src/web/match-access.ts) · [Stored messages](src/server/room-records.ts) · [Chat panel](src/web/chat-panel.ts)

**Deferred to the AI phase.** Boards supports local random self-play with `s`. Local and server AI seats, on-demand engine moves, per-seat search settings, ownership estimates, visit counts, and AI training through self-play remain open. [Goes engine controls](../Goes/src/renderer.ts#L1533) · [Goes training and search](../Goes/ai/Readme.md) · [Boards AI design](Architecture.md#ai-apis)
