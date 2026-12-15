# Boards implementation roadmap

Build Chess and generalized Go as playable local games first, then bring the same games online. The first three phases cover human play. The [AI phase](#4-ai-engines-and-training) builds on the same rules and move APIs. [Architecture and UI design](Architecture.md)

The initial implementation includes the headless rules runtime, the responsive browser workspace, and a self-hosted server. The same move and replay APIs support local and online games. Run `npm test` for rules, record, and server checks, and `npm run test:browser` with a Chromium path for the browser smoke test. [Run Boards](Readme.md#run-boards)

All current games and the Cleg board compiler use the [shared Rust engine](src/engine/lib.rs). Keep new rules in Rust under the corresponding game directory. Exercise the native and WebAssembly builds through the shared host adapter.

## 1. Implement game logic

- Define the shared contracts for board graphs, positions, structured moves, Select/Finish input, player views, and game-tree replay. Give vertices and history nodes stable IDs.
- Implement Chess on the standard board. Cover legal movement, check, castling, en passant, promotion, checkmate, stalemate, and applicable draw rules.
- Implement generalized Go using Goes as the rules reference. Cover configurable board topology, turn order and offered colors, capture and liberty rules, placement limits, passes, positional and situational superko, suicide, scoring, komi, and ply limits. Use representative Goes presets and rule fixtures to check compatibility. [Goes rules and setup](../Goes/Readme.md)
- Verify both games through the same entry points. A structured move and its Select/Finish sequence should produce the same result. Replay two branches from a common position and verify that repetition-sensitive rules use the history of the selected branch.

**Complete when** both games can be played to completion in a headless runner and saved branches replay consistently.

## 2. Implement the UI

- Build the shared board workspace with side panels, main-area controls, and a command input. Support local game setup, ruleset and board presets, move history, and review of game-tree branches.
- Give each game the appropriate board rendering and move feedback. Use the engine's legal selections for Chess destinations and promotion, and for Go placements, color choices, and passes. Route board clicks, buttons, and commands through the same move or match interfaces.
- Adapt the layout for laptops, narrow windows, and phones in both orientations. Check touch and keyboard play, panel toggling, dense-board navigation, and command entry with the on-screen keyboard.

**Complete when** two people can set up, play, and review either game locally using the UI on a laptop or phone.

## 3. Implement the server and online play

- Add account registration and login, session management, and authorization for match seats and spectator views.
- Implement creating, joining, and inviting players to matches. Make the host authoritative for move validation, turn progression, and persistence. Use the same game logic and game-tree format as local play.
- Add match updates, reconnect and state recovery, chat, resignation, and agreed rewinds. Preserve previous continuations when rewinding. Keep account and match session logic separate from the rules engine.
- Verify that competing or retried submissions do not apply a move twice. Exercise an online game from login through completion, including reconnect and replay.

**Complete when** two remote users can play either game and recover their match after a disconnect.

## Goes parity before further game generalizations

Finish the core human-play workflows below before adding more game generalizations. The audit covered Goes' rules, setup and play screens, and multiplayer flows. Boards imported all 19 Goes game presets and compiled all 65 shipped Cleg board programs using the terminal importer. Six shipped board files also opened directly in the browser import path. A comparison of 100 seeded games matched Goes on 3,546 moves, including legal placements, passes, board state, capture credit, territory, scores, and winners across the four scoring modes. [Goes rules and gameplay](../Goes/Readme.md) · [Boards rules options](src/games/go/config.ts)

| Workflow | What Boards has today | Work to complete |
| --- | --- | --- |
| **Find, edit, and reuse a setup** | Go setup offers the Goes Cleg board presets and an editable program with live validation and a preview. Import opens the game in the local library. | Browse the Goes game presets from **New game**. Let users save a setup and start a fresh local or online game from it. Keep Cleg source and seed alongside the resolved graph for later editing. [Goes preset picker and board editor](../Goes/src/renderer.ts#L1302) · [Go setup](src/games/go/web/setup.ts) · [Cleg importer](src/games/go/terminal/import-goes.ts) |
| **Read a position and review large graphs** | Boards shows legal targets, the score and capture totals, and a branching history with ten-ply jumps. Go computes territory ownership. The board supports zoom, pan, orbit, and an editable projection matrix for graph boards. | Add an on-board territory toggle for the viewed node. Show offered colors, per-color stone and territory counts, and placement counts against player and global limits. Provide depth controls for overlapping vertices on spatial boards. Add paging to the History panel for long games. [Goes board and history](../Goes/src/renderer.ts#L1631) · [Goes status and viewport](../Goes/src/renderer.ts#L2868) · [Boards position view](src/games/go/rules.ts#L75) |
| **Track games across visits** | The games list receives live invitations, votes, and updates for active and followed games. **My archive** pages through finished records. Online chat persists with each record. Local games and their chat stay in the tab. [Games list](src/web/game-directory.ts) · [Archive](src/server/match-directory.ts) | Restore each game's review position and camera when switching within a tab. [Review workflow](Issues.md#board-controls-and-review) |
| **Arrange seats before starting** | Hosts reserve seats before listing a fixed or shuffled room. Each account can accept several seats, resign them individually, and vote once on a rewind. [Seats](src/server/seating.ts) · [Votes](src/server/match-mutation.ts) | Complete. [Multiplayer tests](test/online-records.test.ts) |

Provide preset entries labeled for exact Goes compatibility. The current **Standard Go** picker uses 7.5 white komi and **Three-player Go** uses 0, 3, and 6. The corresponding Goes presets use zero komi for every seat, which the importer preserves. Keep the current Boards defaults available. [Goes standard preset](../Goes/public/game_presets/go.json) · [Goes three-player preset](../Goes/public/game_presets/3_player_go.json) · [Boards presets](src/games/go/presets.ts)

Keep Boards' branching rewinds, server restart recovery, and separate board, rules, and match interfaces. Preserve the host's ability to replace a declined invitation. Treat themes, thumbnails, legacy command aliases, and Goes' optional automatic play of forced moves as follow-up conveniences. The [AI phase](#4-ai-engines-and-training) provides engine seats, analysis overlays and training through self-play. The existing `s` command runs local random self-play.

**Complete when** a player can select and edit a shipped spatial board in the browser, save the setup, and reuse it. A Go replay should show territory and placement counts for the selected branch. An account should be able to switch between active and finished matches and resume after reconnecting. Cover these workflows with a few end-to-end cases, including a match with one account taking multiple seats.

## 4. AI engines and training

The [AI APIs](Architecture.md#ai-apis) now support all nine games. [Play against an engine](Readme.md#play-and-analyze-with-ai) or [train an Othello model](training/Readme.md).

**Laptop test limit.** Keep AI engine tests and benchmarks on this laptop below 16-way parallelism. Allow at most 15 concurrent workers in total across all runs, including nested worker pools.

1. **Implemented · Rust search.** The shared single-threaded tree handles draft actions, forced steps, extra turns and weighted chance. Each game registers its own [evaluators](src/ai/registry.rs). Every game supplies a built-in fallback. [Search tests](test/ai.test.ts)
2. **Implemented · Play and review.** Local AI seats and analysis can run in the browser or on the server. Online AI seats run on the server. The UI caches reports per node and draft, supports per-seat budgets and temperatures, and can play consecutive moves. A live move also considers the clock. [Browser tests](test/browser/ai.mjs) · [Server tests](test/ai-online.test.ts)
3. **Implemented · Neural evaluation.** Othello supports multiple named checkpoints in the browser, server and terminal. Keep local weights in the Git-ignored `models/` directory and test the model-free setup. The native runner supports inline inference and a bounded shared batch service. Inline inference was faster for this network on the test laptop. [Cache tests](src/ai/tests.rs)
4. **Implemented · Self-play and training.** The native runner records training decisions and paired matches. PyTorch trains Othello checkpoints and compares exported predictions with Rust. [Experiments](training/Experiments.md) cover randomized decision budgets, policy target pruning, disagreement weighting and equal-time play.
5. **Next · Tune from measurements.** Neural Othello uses variance-scaled exploration after paired trials. Test parallel search with virtual loss and pruning of moves unlikely to catch up. Compare time allocation strategies for live play. Evaluate game-specific auxiliary predictions, uncertainty weighting and subtree value bias correction separately. Add feature encoders and trainers for more games as the evidence warrants. [KataGo methods](../KataGo/docs/KataGoMethods.md)

**Graph search is deferred beyond these stages.** Keep search statistics local to each path. Revisit node sharing only if measurements show substantial repeated work after prediction caching and subtree reuse.

## Code quality

- **Pre-production.** Edits may break backward compatibility with earlier Boards versions, including saved games, databases, APIs, and network protocols.
- **Keep code maintainable and module interfaces clear.** Give each module ownership of its state and behavior. Keep game rules behind the rules API and route UI and server operations through the public entry points.
- **Keep repository layout predictable.** Give each game a directory for its rules and host adapters. Keep shared utilities and registries with their hosts. Portable rules depend on the core, and adapters depend on the rules and their host's contracts. [Repository layout and interfaces](Architecture.md#repository-layout-and-interfaces)
- **Review changes that cross module boundaries.** Identify the owner of the state and contract, update its callers together, and add a focused check for the handoff.
- **Look for duplication.** Reuse code when callers need the same behavior. Small duplication is acceptable when sharing it would obscure the logic or couple unrelated modules.
- **Keep files focused.** Split files when they accumulate distinct responsibilities or become hard to navigate. Group related types and functions so each public entry point is easy to follow.
- **Keep tests selective.** Favor rule edge cases and integration tests that exercise real module boundaries. Use a small number of cases with strong assertions.
