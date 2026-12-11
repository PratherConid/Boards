# Boards code quality issues

These findings come from the repository review at `4d1c818`. Unchecked items remain open. [Code quality guidelines](Roadmap.md#code-quality) · [Module boundaries](Architecture.md#module-boundaries)

## Medium-priority bugs

- [x] **01 · Local clocks stay stopped after rewinding a finished game.** In timed Chess, play e4, agree to a draw, rewind to e4, and play e5. The clock still has no running seat or deadline. Restart the local clock when a rewind restores a playable position. Check that online clocks stay paused during a pending vote. [Clock transitions](src/match/session.ts#L136) · [Local rewind](src/web/match-access.ts#L48)

- [x] **02 · Chat drafts cross rooms and accounts.** Type a message in room A, then open room B or switch accounts. The same textarea retains the draft and sends it to the active room. A delayed response can also clear an identical draft in another room. Scope the draft and pending send to the room and account, and check ownership before clearing the field. [Chat submission](src/web/chat-panel.ts#L25) · [Room switch](src/web/chat-panel.ts#L45)

- [x] **03 · Cylinder Chess exposes a toroidal graph.** The 8×8 graph has 128 edges because the grid constructor wraps both axes. Movement wraps only the files. Support independent wrapping by axis and check for 120 edges, including a1–h1 and excluding a1–a8. [Chess board](src/games/chess/rules.ts#L59) · [Grid constructor](src/core/topologies.ts#L11) · [Movement geometry](src/games/chess/geometry.ts#L32)

- [x] **04 · Generated Go titles can exceed the online limit.** Choose Forced-pass-only Go and the bundled `rect_19_19_nis_…` preset. With the game name left blank, setup generates an 89-character title and the server rejects it. Share the 80-character limit and shorten generated names before submission. [Go title](src/games/go/web/setup.ts#L91) · [Setup submission](src/web/setup.ts#L134) · [Server validation](src/server/matches.ts#L73)

- [x] **05 · Gomoku Swap2 accessibility labels can identify the wrong player.** Open with A1, B1, C1 and let Player 2 take Black. The accessible label for A1 still says “Player 1 stone” because the fallback treats color indices as seat indices. Supply explicit stone color labels or resolve ownership through the current seat colors. Check both color assignments. [Gomoku position](src/games/gomoku/rules.ts#L74) · [Accessible labels](src/web/board/accessibility.ts#L6)

## Large-board performance

- [ ] **06 · Camera motion updates every accessibility button each frame.** A 128×128 board triggers 32,768 CSS position assignments per frame. WebGL already handles pointer picking. Position the active control as needed and compute keyboard navigation coordinates on demand. Measure per-frame work while rotating and verify touch, pointer, and keyboard selection. The browser test currently uses these button positions to aim clicks. [Board surface](src/web/board/surface.ts#L173) · [Browser test](test/browser/page.mjs#L21)

- [ ] **07 · Cleg face selection converts sparse graphs to dense matrices and back.** At 16,384 vertices, the intermediate byte matrix alone requires 256 MiB. Let shape enumeration consume sparse adjacency directly. Compare selected faces and their order for fixed seeds across triangle, quad, and randomized selectors. [Face selection](src/core/cleg/faces.ts#L19) · [Topology](src/core/cleg/runtime/topology.ts#L20)

## Smaller issues

- [ ] **08 · Castling highlights differ by Chess variant.** From the same starting arrangement, standard kingside castling marks e1 and g1. Chess960 also marks h1 and f1. Choose a consistent policy and test both variants with the same position. [Move encoding](src/games/chess/rules.ts#L73) · [Highlight selection](src/games/chess/rules.ts#L206)
- [ ] **09 · Server timestamps use two time sources.** Chat and match storage call `Date.now()` directly while deadline handling uses the injected clock. Use the injected clock consistently so tests can control chat timestamps and listing order. [Chat](src/server/matches.ts#L186) · [Store](src/server/match-store.ts#L67)
- [ ] **10 · Remove two unused imports.** The stricter TypeScript check reports `setting` in [Chess setup](src/games/chess/web/setup.ts#L3) and `goRules` in [variant tests](test/variants.test.ts#L20). Verify with `npx tsc --noEmit --noUnusedLocals --noUnusedParameters`.

## Review baseline

At the reviewed revision, all 41 automated tests and the Chromium smoke test passed. All 66 bundled Cleg board programs compiled with seed 1. The stricter TypeScript check reported the two imports in issue 10. [Test commands](Readme.md#run-boards)
