# Boards code quality issues

These findings come from the repository review at `4d1c818`. Each unchecked item is open. Start with record integrity, rewinds, and clocks. Then address the shared interfaces, large-board performance, and file organization. [Code quality guidelines](Roadmap.md#code-quality) · [Module boundaries](Architecture.md#module-boundaries)

## High-priority bugs

- [x] **01 · Rewinding can repeat a Quantum Go measurement.** On a 3×3 board with `maxWorlds = 1`, submit `[0, 1, 9]`. The move creates node 1 and its measurement creates node 2. Rewinding to node 1 samples again and appends node 3. Either restrict rewind targets to decision nodes or follow the recorded outcome. Verify that a rewind preserves the measurement and the number of children. [Game tree](src/core/game-tree.ts#L192) · [Rewind control](src/web/playroom-view.ts#L111)

- [x] **02 · The board can show the wrong position after a rewind.** In three-player Go, resign Black, view the root, and rewind. The engine carries Black's resignation forward and applies a forced pass. The UI still shows Black to move at the root. The next move creates a variation while the live game waits for White. Have the match interface distinguish a pending vote from a completed rewind and return the resulting live node. Follow that node if the player is still viewing the requested target. Verify the next move advances the live game. [Rewind logic](src/core/game-tree.ts#L192) · [Match interface](src/web/match-access.ts#L18) · [View update](src/web/playroom.ts#L91)

- [x] **03 · A tied Go game becomes a Black win after SGF export and import.** Set both komi values to zero and pass twice on an empty board. Go reports both seats as tied for first. The exporter picks the first seat and writes `RE[B+0]`. Write `RE[0]` for a two-player tie and verify the round trip preserves the draw. See issue 13 for the shared result contract. [Go scoring result](src/games/go/rules.ts#L44) · [SGF export](src/games/go/sgf-export.ts#L50) · [SGF import](src/games/go/sgf.ts#L43)

- [x] **04 · Terminal saves can overwrite Cleg source with JSON.** The file registry has a Cleg reader only. Calling `writeMatchFile` with a `.cleg` filename returns JSON that `readMatchFile` cannot parse under the same name. Reject registered read-only formats before opening the output file and suggest a `.json` filename. Check that the original program survives a rejected save. [File formats](src/match/files.ts#L36) · [Terminal save](src/cli.ts#L120)

- [x] **05 · One unreadable match can block other clock expirations.** In a test database with three due games, give the middle record an unsupported rules version. Every timer pass stops at that record. The last game stays active and the first game's committed update can miss publication. Isolate failures per match, publish successful expirations, and keep failed deadlines from monopolizing later batches. [Expiry loop](src/server/matches.ts#L33) · [Deadline query](src/server/match-store.ts#L87) · [Update publication](src/server/create.ts#L18)

## Medium-priority bugs

- [ ] **06 · Local clocks stay stopped after rewinding a finished game.** In timed Chess, play e4, agree to a draw, rewind to e4, and play e5. The clock still has no running seat or deadline. Restart the local clock when a rewind restores a playable position. Check that online clocks stay paused during a pending vote. [Clock transitions](src/match/session.ts#L101) · [Local rewind](src/web/match-access.ts#L46)

- [ ] **07 · Chat drafts cross rooms and accounts.** Type a message in room A, then open room B or switch accounts. The same textarea retains the draft and sends it to the active room. A delayed response can also clear an identical draft in another room. Scope the draft and pending send to the room and account, and check ownership before clearing the field. [Chat submission](src/web/online-panel.ts#L18) · [Room switch](src/web/online-panel.ts#L62)

- [ ] **08 · Cylinder Chess exposes a toroidal graph.** The 8×8 graph has 128 edges because the grid constructor wraps both axes. Movement wraps only the files. Support independent wrapping by axis and check for 120 edges, including a1–h1 and excluding a1–a8. [Chess board](src/games/chess/rules.ts#L53) · [Grid constructor](src/core/board.ts#L96) · [Movement geometry](src/games/chess/geometry.ts#L32)

- [ ] **09 · Generated Go titles can exceed the online limit.** Choose Forced-pass-only Go and the bundled `rect_19_19_nis_…` preset. With the game name left blank, setup generates an 89-character title and the server rejects it. Share the 80-character limit and shorten generated names before submission. [Go title](src/games/go/web/setup.ts#L91) · [Setup submission](src/web/setup.ts#L138) · [Server validation](src/server/matches.ts#L65)

- [ ] **10 · Gomoku Swap2 accessibility labels can identify the wrong player.** Open with A1, B1, C1 and let Player 2 take Black. The accessible label for A1 still says “Player 1 stone” because the fallback treats color indices as seat indices. Supply explicit stone color labels or resolve ownership through the current seat colors. Check both color assignments. [Gomoku position](src/games/gomoku/rules.ts#L69) · [Accessible labels](src/web/board/accessibility.ts#L6)

## Shared interfaces

- [x] **11 · Games lack typed structured moves.** Every game uses the default dictionary of selections despite the generic `Move<Fields>` type. Go constructs placement fields independently in the rules and two importers. Define game-owned types and constructors for validated moves. Keep Select/Finish game-independent and validate records on input. Check that a Go placement from each importer matches one created through play. [Move type](src/core/move.ts#L10) · [Go rules](src/games/go/rules.ts#L57) · [SGF](src/games/go/sgf.ts#L100) · [Goes](src/games/go/goes-record.ts#L68)

- [x] **12 · Move validation repeats across layers.** A single e2–e4 action sequence triggered three calls to `input.validate` after decoding. The tree discards part of the decoded choice, all nine games validate again in `play`, and Chess also validates when generating notation. Pass a typed validated choice through application and labeling. Verify that structured moves, action sequences, and replay each use one authoritative validation path. [Game tree](src/core/game-tree.ts#L149) · [Rules contract](src/core/rules.ts#L56) · [Chess](src/games/chess/rules.ts#L171) · [Checkers](src/games/checkers/rules.ts#L123)

- [x] **13 · Game logic depends on English result descriptions.** SGF extracts score margins from prose, PGN searches for “time”, the tree checks for “Resignation”, and hexagonal Chess checks for “Stalemate” to assign scores. Define a stable termination kind, explicit outcome semantics, and optional scores or margins. Verify that changing display wording preserves scoring and exports. [GameResult](src/core/rules.ts#L12) · [Timeouts](src/core/game-tree.ts#L84) · [Chess scoring](src/games/chess/rules.ts#L158) · [PGN](src/games/chess/pgn-export.ts#L45) · [SGF](src/games/go/sgf-export.ts#L52)

- [x] **14 · Dots and Boxes has two competing configuration formats.** The terminal default stores grid dimensions and the browser stores a graph and faces. Supplying 4×4 box dimensions with one selected face silently produces all 16 faces. Resolve defaults in the game module, use one graph-and-faces representation for saved games, and reject ambiguous inputs. Check that terminal and browser defaults produce equivalent records. [Dots configuration](src/games/dots/board.ts#L29) · [Game catalog](src/games/definition.ts#L70) · [Browser setup](src/games/dots/web/setup.ts#L20)

## Large-board performance

- [ ] **15 · Camera motion updates every accessibility button each frame.** A 128×128 board triggers 32,768 CSS position assignments per frame. WebGL already handles pointer picking. Position the active control as needed and compute keyboard navigation coordinates on demand. Measure per-frame work while rotating and verify touch, pointer, and keyboard selection. The browser test currently uses these button positions to aim clicks. [Board surface](src/web/board/surface.ts#L173) · [Browser test](test/browser-smoke.mjs#L117)

- [ ] **16 · Cleg face selection converts sparse graphs to dense matrices and back.** At 16,384 vertices, the intermediate byte matrix alone requires 256 MiB. Let shape enumeration consume sparse adjacency directly. Compare selected faces and their order for fixed seeds across triangle, quad, and randomized selectors. [Face selection](src/core/cleg/faces.ts#L17) · [Topology](src/core/cleg/runtime/topology.ts#L20)

## File organization and test structure

The line counts below describe the reviewed revision. Split by responsibility and update inherited comments that point to Goes-specific paths. Preserve Cleg vertex ordering and seeded results when moving code.

- [x] **17 · Separate board constructors, modifiers, and registration** in [boardConfig.ts](src/core/cleg/runtime/boards/) (2,299 lines).
- [x] **18 · Separate the interpreter, built-ins, and graph operations** in [clegEval.ts](src/core/cleg/runtime/clegEval.ts) (2,170 lines).
- [x] **19 · Separate fractal construction from individual shape definitions** in [fractal.ts](src/core/cleg/runtime/fractals/) (1,019 lines).
- [x] **20 · Separate selector parsing, evaluation, and conversion** in [selector.ts](src/core/cleg/runtime/selectors/) (971 lines).
- [x] **21 · Extract the browser driver and isolate smoke scenarios** in [browser-smoke.mjs](test/browser-smoke.mjs) (630 lines). Give each scenario explicit setup so it can run independently.
- [x] **22 · Extract a reusable server fixture and split the online integration test** in [online.test.ts](test/online.test.ts) (315 lines). Keep reconnect, replay, clocks, and voting scenarios independently reproducible.

## Smaller issues

- [ ] **23 · Castling highlights differ by Chess variant.** From the same starting arrangement, standard kingside castling marks e1 and g1. Chess960 also marks h1 and f1. Choose a consistent policy and test both variants with the same position. [Move encoding](src/games/chess/rules.ts#L68) · [Highlight selection](src/games/chess/rules.ts#L202)
- [ ] **24 · Server timestamps use two time sources.** Chat and match storage call `Date.now()` directly while deadline handling uses the injected clock. Use the injected clock consistently so tests can control chat timestamps and listing order. [Chat](src/server/matches.ts#L178) · [Store](src/server/match-store.ts#L67)
- [ ] **25 · Remove two unused imports.** The stricter TypeScript check reports `setting` in [Chess setup](src/games/chess/web/setup.ts#L3) and `goRules` in [variant tests](test/variants.test.ts#L19). Verify with `npx tsc --noEmit --noUnusedLocals --noUnusedParameters`.

## Review baseline

At the reviewed revision, all 41 automated tests and the Chromium smoke test passed. All 66 bundled Cleg board programs compiled with seed 1. The stricter TypeScript check reported the two imports in issue 25. [Test commands](Readme.md#run-boards)
