# Boards

Boards is a platform for graph-based board games. The current implementation supports human play, with shared move and replay APIs designed for a future AI engine.

## Run Boards

Install Node.js 24 or newer, then run these commands from the repository.

```sh
npm ci
npm test
npm start
```

In Windows PowerShell, use `npm.cmd` if the shell blocks `npm.ps1`.

Open `http://127.0.0.1:4173`. The site opens a local Chess game. Use **New game** to choose a ruleset and board, or **Connect** to register or log in. Local games live in the current tab until you reload or close it. Use **More → Export game** to keep a JSON copy, then **Import game or preset** to reopen it. To play remotely, open the same Boards server from both browsers. **Connect** accepts a server URL, match link, or match ID. Share the URL of a listed match so others can join or spectate. For a private match, invite the other account from the **Game** panel.

While reviewing an earlier position in a local game, make a move to explore a branch. Seated players can also branch from earlier positions in a finished online game. Use **Live** to return to the live position. Open **More** and choose **Play from this position locally** to copy the tree and continue from the viewed node in an untimed local game.

The game picker includes Chess, Chess960, generalized Go, English checkers, international draughts, Othello, Gomoku, Hex, Dots and Boxes, and Amazons. Experimental Chess boards include 8×10, 10×8, an 8×8 cylinder with the outer files joined, and Gliński's 91-cell hexagonal board. Chess960 accepts a starting position number and uses the king and rook squares for castling input. [FIDE Chess960 rules](https://handbook.fide.com/chapter/E012023) · [Cylinder Chess reference](https://www.chessvariants.com/dictionary/cv-guide.pdf#page=9) · [Hexagonal Chess rules](https://www.chessvariants.com/books.dir/cecv/203212.pdf#page=2)

Chess automatically recognizes common dead material, forced lines that eliminate mating possibilities, and sealed pawn walls. Players can use an agreed draw for other dead positions. [FIDE Laws of Chess](https://handbook.fide.com/chapter/E012023)

International draughts uses maximum captures and flying kings. Hex offers the swap opening rule and highlights the completed connection. [International draughts rules](https://www.fmjd.org/docs/Annex_1.pdf) · [Hex rules](https://webhomes.maths.ed.ac.uk/~csangwin/hex/index.html)

Othello and Checkers let you set board width and height independently, up to 16,384 squares in total. Othello starts with four discs near the center. Checkers offers **English checkers · 8×8** and **International draughts · 10×10** as presets. You can resize either preset and play with its rules. Checkers starts both sides with the same number of pieces and crowns on the far rank.

In Amazons, each turn selects an amazon, its landing square, and the square to block with an arrow. The board previews the relocation before the arrow is chosen. [Amazons rules](https://nestorgames.com/rulebooks/AMAZONS_EN.pdf)

Go includes Tetris Go, multi-seat and multi-color presets, and a **Board Constructor** with a board preview. Pick a Cleg preset or edit its program directly. Choose rules independently and configure seats, stone colors, scoring, limits, and turn order. Advanced rules are editable as JSON. Experimental Quantum Go supports local play, double and triple moves, and replay of recorded measurements. [Quantum Go rules, version 1.6](https://quantumgo.net/quantum_go_v1.6.pdf)

Dots and Boxes shares the **Board Constructor** and adds a **Shape Selector**. The default 5×5 grid of dots has 16 claimable boxes. Use `(all tri)` on a triangular board such as `triB(5);`, or `(rpkn 5 (all quad))` to keep five randomly chosen quadrilaterals. Cleg quads are four-edge cycles with neither diagonal present. The preview reports the number of claimable shapes. [Dots and Boxes rules](https://mathworld.wolfram.com/DotsandBoxes.html) · [Cleg selector syntax](src/core/cleg/runtime/selector.ts)

Online Go supports up to 4,096 vertices, 12 seats, and 16 colors. The Cleg constructor can generate graphs of up to 16,384 vertices for local play.

All boards and setup previews use WebGL 2 and open with the camera directly overhead. **Reset view** returns to that angle. Go draws small spheres at empty intersections and full-size stones at occupied intersections. Both are centered on the vertex. Drag to orbit, Shift+drag to pan, and scroll or pinch to zoom. On touchscreens, drag with two fingers to pan. The **View** menu also has zoom, camera lock, and a square or vertex finder. Arrow keys move focus across the board, and Enter selects the focused point.

Choose **Fullscreen** next to **Panels** to give the canvas the full screen. Cancel, Rewind, Resign, and any choices needed to complete a move are centered below the board. Rewind applies to the earlier position you’re viewing, subject to the match’s rewind rules. Use **Exit fullscreen** or Escape to return to the workspace.

For graph boards, open **Game details → Game → Projection matrix** to change how board dimensions map to X, Y, and Z. Press Enter or leave a field to apply it. Up and Down nudge a coefficient by 0.05. **Reset matrix** restores the Goes defaults. The projection stays with the match in the current tab.

Choose a clock in **New game** for timed play. Online clocks start when all seats are filled and pause while a rewind vote is pending. An accepted rewind preserves time already spent. The host records timeouts in game history so they replay with the rest of the match. In Chess and draughts, use the **Game** panel to offer or accept a draw online.

An online host can choose fixed seats or shuffle the players when the room fills. The shuffle assigns players to the ruleset's existing seats, so turn order, colors, and scoring follow the chosen rules.

The application currently uses TypeScript for the shared rules, browser client, and Node server. The online server stores accounts, sessions, and immutable game definitions in SQLite. It appends game-tree nodes in the same transaction as the live position and request receipt. After the initial snapshot, clients can receive new nodes and updated match information. Set `BOARDS_DATA` to change the default database path of `data/boards.sqlite`. The default listener is `127.0.0.1:4173`. Set `BOARDS_HOST` and `BOARDS_PORT` for a different listener.

To play across a local network, set `BOARDS_HOST=0.0.0.0` on the server and open its LAN address from both devices.

For a public deployment, serve Boards through an HTTPS reverse proxy and set `BOARDS_SECURE_COOKIES=1`. Preserve the incoming `Host` header and stream match updates without buffering.

The build checks and compiles the TypeScript modules and bundles the browser JavaScript and CSS with esbuild. The server serves the static assets with compression and cache validation. [esbuild](https://esbuild.github.io/)

For terminal play, run `npm run cli -- chess` or `npm run cli -- go 9`. Run `npm run cli -- record game.json` to open a saved game. Type `help` to see the commands.

Run `npm run test:browser -- /path/to/chromium` for a browser smoke test using a temporary local server. You can also set `BOARDS_CHROMIUM` to an executable path and run `npm run test:browser`. It covers WebGL camera controls and depth picking, Chess branches, keyboard command completion, mobile Go touch play, landscape command entry, and reconnect after a temporary server failure.

### Exchange Chess and Go records

**Import game or preset** and the terminal `record` command accept one PGN or Go SGF game per file. PGN imports Chess and Chess960 moves, including FEN starts and nested variations. Go SGF imports rectangular boards, root setup stones, komi, passes, and variations. Both import the declared main-line result. Comments and board markup are omitted. [PGN specification](https://www.saremba.de/chessgml/standards/pgn/pgn-complete.htm) · [SGF specification](https://www.red-bean.com/sgf/sgf4.html) · [Go SGF properties](https://www.red-bean.com/sgf/go.html)

Use **More** to export PGN from standard Chess or Chess960 and SGF from compatible two-color rectangular Go. The terminal `save` command chooses the format from the filename. Interchange files follow the live line and can extend it through a stored continuation. Boards JSON preserves the exact live position, each control and chance event, and clocks.

### Import from Goes

**Import game or preset** accepts Boards JSON records, Goes presets and finished games, and Cleg board files. The **Board Constructor** offers all 65 Goes board presets, a 5×5 preset, and an editable Cleg program. Changes update the board preview. Boards ships the Goes parser, type checker, and evaluator for both setup and imports. Programs can define functions and compose board constructors and modifiers. Text boards load their fonts from the Boards server. [Cleg entry point](src/core/cleg/index.ts) · [Board presets](public/board_presets/)

Each **New game** setup for Go or Dots and Boxes draws a fresh 32-bit board seed. The preview and the game use the same seed for construction and optional shape selection. Boards saves the resolved graph and, for Dots and Boxes, the selected boundaries for replay.

The command-line importer writes a Boards record with resolved vertices and edges. Standalone Cleg files use seed `0`. Goes records use the recorded `boardSeed`, and replay of a randomized finished game requires that seed.

```sh
npm run import:goes -- board.cleg board.json
npm run import:goes -- finished-game.json boards-game.json
```

The Cleg runtime in `src/core/cleg/runtime/` is adapted from Goes revision `515d8d00ff6efa280737ee9cd841b2baeb34ecd7`. Cleg programs can also use the Boards constructors `torusB(w, h)` and `hexGridB(w, h)`. Evaluation has a work budget and supports boards of up to 16,384 vertices. [Goes Cleg source](../Goes/shared/clegEval.ts) · [Bundled font licenses](public/fonts/cleg/)

## Architecture

Goes provides a reference for the capabilities Boards should support. A user can build a board, configure a ruleset, assign seats to humans or bots, and play locally or online. Hosted matches can support invitations, spectators, chat, reconnects, resignations, agreed rewinds, and finished-game review. The same game can run headlessly for search, self-play, and engine matches.

The main design choice is to share one rules implementation across live play, replay, and AI simulation. A game module supplies the rules, move selection schema, and player views. Board construction, match hosting, rendering, search, and model training use those contracts.

The human-play implementation starts in the game catalog. Games implement `Rules` and provide a `MoveInput` adapter for building a `Move` from stable numbered selections. `GameTree` stores those moves and resolved rule events. `MatchSession` adds the live cursor, revision, and clock. The browser depends on `MatchAccess` for local and online play. The Node server uses the same session and keeps authorization, storage, and the network stream in separate modules. [Game catalog](src/games/catalog.ts) · [Rules API](src/core/rules.ts) · [Move input](src/core/move.ts) · [Game tree](src/core/game-tree.ts) · [Match session](src/match/session.ts) · [Browser match interface](src/web/match-access.ts)

The shared setup dialog owns match settings such as clocks and online seat assignment. Each game's setup adapter reads its own fields and returns a typed game configuration. The dialog prepares one validated configuration for the preview and Start, and invalidates it as soon as a game field changes. Game record formats, terminal glyphs, and online configuration limits likewise live in adapters for the games that supply them. [Setup contract](src/web/games/setup-fields.ts) · [Go setup](src/web/games/go/setup.ts) · [Record format contract](src/games/record-format.ts) · [Terminal game adapters](src/terminal/games/) · [Online validation](src/server/games/)

### Module boundaries

| Module | Owns | Exposes |
| --- | --- | --- |
| Board | Graph construction, validation, stable vertex IDs, optional layout | A versioned board definition with ordered vertices, edges, and metadata. Rules may use named edge relations or coordinates where geometry matters, such as chess ranks and files. Renderers consume layout separately. |
| Game | Typed rules configuration, complete position and rule history, move legality, transitions, scoring, and visibility | A pure rules API over opaque positions and a projection for each player or spectator. |
| Move input | The draft and the translation between structured moves and AI action IDs | Initialize a draft, inspect its choices, and step it. A game supplies the selection schema and continuation queries. |
| Game record | Persistent game tree, branch ancestry, and replay | Read a position or its continuations, append a validated variation, and replay a selected line. |
| Match | Seat assignment, authority, clocks, live branch, and coordination | Start or join a match, submit a decision, request a match command, and subscribe to a permitted view. |
| AI | Decision selection, search, feature encoding, inference, self-play, and training | An agent interface for play and an evaluator interface for batched policy and value predictions. |
| App and adapters | Board editor and rendering, local hosting, network transport, accounts, bot workers, and storage | Configured entry points for local play, online play, and headless runs. |

Board constructors and presets can carry forward Goes' programmable topology. Construction runs before a match begins and yields a fixed vertex table for that match. A game definition pins the resolved board, ruleset ID and version, validated rules options, and move-input version. Seat assignment, time controls, and hosting policy belong to match setup. Persist the resolved board or a versioned constructor and seed that reproduce its exact vertex ordering.

The game catalog resolves defaults and freezes an owned copy of the match configuration. Older records with omitted defaults use the same resolver. A full snapshot must match that definition and the recorded rules and action versions before it can update an existing session. [Game definitions](src/games/definition.ts) · [Match session](src/match/session.ts)

A ruleset validates its board requirements at setup. The Go family can share liberty, capture, and history code on general graphs. Tetris Go can add its group-size legality check to that family. Quantum Go can use applicable Go mechanics while storing alternative positions and defining its own measurements. Chess can require the standard square set and rank/file metadata. Keep reusable mechanics close to the games that share them, and extract a shared contract when their semantics agree. [Goes configuration and gameplay](../Goes/Readme.md)

```mermaid
flowchart LR
    UI["UI or network client"] --> Match
    Match --> Agent["Bot controller"]
    Match --> Input["Move input"]
    Match --> Rules["Game rules"]
    Match --> Record["Game record"]
    Record --> Rules
    Agent --> Input
    Agent --> Search
    Search --> Input
    Search --> Rules
    Search --> Eval["Batched evaluator"]
    Input --> Rules
    Rules --> Board
```

Arrows point from a caller to the contract it uses. The application selects and wires the concrete ruleset, move input, and optional evaluator. AI and match hosting can use the game runtime in the same process or through an adapter. Self-play uses the same runtime and agent contracts in a headless runner.

### Repository layout and interfaces

- **Keep dependencies directed toward the rules and runtime.** The core owns portable contracts and utilities. Game modules depend on the core. Browser, server, and terminal adapters use those public contracts and keep DOM, HTTP, storage, and terminal concerns in their own layers.
- **Group code by responsibility and game.** Keep each game's rules and configuration under `src/games/<game>` and its client or host adapters in the layer that uses them. Use the same game identifier across those layers. Registries select implementations. Shared helpers belong at the narrowest layer where callers use the same behavior.
- **Give state one owner.** Use typed values and explicit operations across module boundaries. Validate external inputs at their entry points, and keep versioned game definitions stable for saved records and reconnects. When changing an interface across layers, identify its owner, callers, compatibility needs, and a test for the handoff.

### Board presentation

Rules expose the graph, the viewer's position, and the available actions. In the browser, setup previews and live play select a board presenter from the same registry. The presenter prepares the static geometry and any glyphs for that board. For each position, it uses the visible pieces, available vertices, draft, and focus to produce a world-space scene. Rendered objects can carry a vertex ID for picking, and the presenter can supply game-specific accessibility descriptions. [Rules API](src/core/rules.ts) · [Presenter registry](src/web/games/board-presenters.ts) · [Scene and presenter contracts](src/web/board/scene.ts)

Each game keeps its presentation in `src/web/games/<game>/board.ts`. Go owns intersection spheres and star points, Chess owns piece glyphs, and Othello owns disc flips. Presenters compose shared functions in `src/web/games/shared/` for graph edges, square and hex tiles, piece meshes, and vertex highlights. Hexagonal Chess uses the same tile helper as Hex. [Go presenter](src/web/games/go/board.ts) · [Othello presenter](src/web/games/othello/board.ts) · [Shared presentation functions](src/web/games/shared/)

The shared board layer in `src/web/board/` owns camera and input handling, accessibility controls, WebGL drawing, and depth-based picking. It receives the selected presenter from the browser and draws the scene it prepares. A click or tap returns a vertex ID to the existing move-input flow. The surface schedules animation frames, and each presenter defines its own transitions. [Board surface](src/web/board/surface.ts) · [WebGL renderer](src/web/board/webgl.ts)

Presenters declare whether their geometry supports an editable projection. The projection editor owns the matrix for each match in the tab. Layout validates all three rows against the graph's embedding dimension before using the matrix for geometry and picking. [Presenter contract](src/web/board/scene.ts) · [Projection editor](src/web/board/projection-editor.ts) · [Board layout](src/web/board/layout.ts)

### Design rationale

- **Rules stay portable.** Goes maintains game rules in TypeScript and C++. Boards uses one rules implementation behind the game API so legality, chance, and replay agree across clients and bots. Each runtime can optimize branching behind the same position contract. [Goes' C++ and TypeScript differences](../Goes/ai/Readme.md#differences-from-the-typescript-engine)
- **Configuration follows ownership.** Goes' `GameConfig` groups the board program, Go rules, and player slots. Boards gives board construction, ruleset configuration, and seat assignment independent schemas. A match references the first two through its game definition and manages its own occupants. This lets a ruleset or host evolve without editing every game's configuration model. [Goes game configuration](../Goes/shared/gameConfig.ts)
- **The application owns connections.** Goes creates its server connection in the renderer module. In Boards, the application wires a local or network match client into the UI. The same board screen can render a live match, an offline game, or a replay from its view contract. [Goes renderer](../Goes/src/renderer.ts)
- **Worker placement is a deployment decision.** Goes starts a process per AI-assisted match, and its inference requests carry move history for state reconstruction. Boards' agent API is scoped to an authorized search root and revision. A host can update a resident worker or reconstruct a root from a snapshot when needed. Choose in-process execution, a worker pool, or process isolation based on throughput and failure isolation. Evaluator batching can span independent searches that use compatible models. [Goes hosting](../Goes/Readme.md) · [Goes inference server](../Goes/ai/Readme.md#inference-server)

Preserve behaviors such as turn-list-sensitive superko and permanent resignation in the Goes-compatible rules profile. Each ruleset owns its own turn schedule, visibility, and rewind semantics.

### Game and move input APIs

The following signatures describe responsibilities. Concrete state, observation, and configuration types come from the selected game.

```ts
type Status =
  | { kind: "decision"; actor: SeatId }
  | { kind: "chance" }
  | { kind: "terminal"; result: GameResult };

type Transition<Position> = {
  position: Position;
  events: readonly RuleEvent[];
};

type PlayResult<Position> =
  | { kind: "applied"; transition: Transition<Position> }
  | { kind: "rejected"; reason: RuleError };

type PlayerDecision<Move> =
  | { kind: "move"; move: Move }
  | { kind: "control"; command: RuleCommand };

type InputResult<Draft, Move> =
  | { kind: "draft"; draft: Draft }
  | { kind: "complete"; decision: PlayerDecision<Move> }
  | { kind: "rejected"; reason: InputError };

type ActionView = {
  phase: PhaseId;
  options: readonly { action: ActionId; option: OptionId }[];
  enabled: readonly ActionId[];
};

interface GameRules<Config, Position, Move, View, Outcome> {
  initial(board: BoardDefinition, config: Config): Position;
  status(position: Position): Status;
  view(position: Position, viewer: Viewer): View;
  play(position: Position, move: Move): PlayResult<Position>;
  control?(position: Position, command: RuleCommand): PlayResult<Position>;
  chance?: {
    sample(position: Position, random: RandomSource): Outcome;
    resolve(position: Position, outcome: Outcome): Transition<Position>;
  };
}

interface MoveInput<View, Draft, Move> {
  begin(view: View): Draft;
  inspect(view: View, draft: Draft): ActionView;
  step(view: View, draft: Draft, action: ActionId): InputResult<Draft, Move>;
  encode(view: View, decision: PlayerDecision<Move>): readonly ActionId[];
}
```

- **Rules transitions.** A position carries all state and history needed for future transitions, including information such as superko, castling rights, or possible Quantum Go boards. Callers can branch from a position without changing it. A transition returns a new position and typed events. An invalid request leaves the position untouched. A permitted failed attempt, such as a Quantum Go attempt that counts as a pass, returns a transition. The rules supply the next actor explicitly and can also perform deterministic forced effects, such as advancing past resigned seats.
- **Views and selections.** The rules project what each player or spectator can see. The move input module uses the actor's view and rule-supplied continuation queries, so it can generate choices on demand. When a query runs on the host, its result can reveal only information available to that actor. `ActionView` describes the current phase, palette and enabled action IDs. The private draft belongs to the acting player and is bound to the current match revision. Finish emits a complete decision for submission to the host. The inverse encoding takes a decision available through the input interface and returns its canonical sequence.
- **Chance and results.** A ruleset that enters a chance state implements the chance API. Random game setup can start in a chance state. The match and search supply their own random sources. The rules define the distribution and apply a selected outcome deterministically. Games may expose weighted outcomes when practical for search. Game results identify each seat's outcome, including ties and any ruleset-specific score. Search selects a utility component by the acting seat.

A game can expose rule-visible control transitions alongside `play`, such as a resignation that changes which seats can act. The match layer authenticates and authorizes the command and the rules define its game effect. This also leaves lobby membership, chat, and rewind voting in match coordination.

### Game tree and replay

Store each game as a rooted tree. The root holds the initial game definition. Each child has a stable node ID, one parent, and the decision or rule transition that reached it, including any resolved chance outcome. A node can have multiple children. For example, the chess position after `1. e4` can have children for both `1…e5` and `1…c5`. Further decisions extend either child independently.

- **Read and replay.** `position(nodeId)` reconstructs a node by following its root-to-node history, optionally from a cached rules snapshot. `children(nodeId)` lists available continuations. Two nodes with the same board layout can have different superko history, repetition counts, or castling rights. Give each node its own history identity.
- **Create a variation.** Playing a different move from a reviewed position adds a child and preserves its siblings. Repeating a move follows its existing child and any recorded forced moves or chance outcomes. If an imported record has several matching children, play follows the first in tree order.
- **Play a live line.** A match points at one live node in the tree. A successful submission advances that pointer along an existing or new continuation. Reviewing or exploring a variation leaves the live pointer alone. Multiple live matches can continue from different nodes with their own seats, clocks, and revisions.

A path through a saved game tree is a line. The AI can analyze any permitted node using its position and history. Search can create temporary branches or share equivalent positions internally. Saving a variation is an explicit game-record operation.

### Match and client API

- **Submit.** The host accepts `submit(matchId, expectedRevision, requestId, decision)`. An authenticated retry of the same request returns its recorded result before the stale-revision check for new submissions. For a new request, validate the authorized seat, deadline, and current revision. Decode a complete action sequence to the same decision type as a direct structured submission. Apply the same schema and submission checks to both forms, then resolve immediate chance and forced effects. Commit the new nodes, live pointer, revision, and request result together before publishing a filtered update. Competing submissions against one revision cannot both apply.
- **Subscribe.** Supply a viewer-specific snapshot followed by stream updates. A reconnect resumes from a valid cursor or takes a fresh snapshot. The stream cursor tracks delivery, including match events such as chat. The game revision identifies the state a decision targets. A commit can contain several rule transitions, such as a move followed by forced passes. Use stable history references for individual positions available to review. Countdown display updates leave the revision alone. A timeout or another authoritative change that invalidates a decision advances it.
- **Rewind.** The match authorizes the vote and locks play according to the match policy. Each vote identifies its proposal so several seats can respond concurrently. An accepted rewind records the target node, updates the live pointer, and creates a new match revision. Preserve the previous continuation as a variation. If restoration changes rule state, such as carrying over a permanent Goes resignation and applying forced passes, record those changes on a new branch from the target so the original node still replays faithfully.
- **Replay.** Store the initial game definition, submitted structured decisions, rule-visible controls, and resolved chance outcomes in a versioned record. A permitted attempt that becomes a pass still records the submitted decision. Record clock changes when they are part of the review record. Apply viewer permissions to replay, history, and live updates. The host retains private positions and authoritative events. Transport schemas and storage formats live at the adapter boundary.

A headless runner, in-process local host, and network host can use this contract. Human and AI decisions take the same validation path.

### User interface

Use a board-first workspace for local games, online play, spectating, and replay. Keep Goes' direct board controls, command entry, and docked, full-screen, and board-only panel modes. Organize the panels by task so players can keep playing while opening history or chat, and give longer tasks such as editing a custom board the space they need. [Goes layout and controls](../Goes/index.html) · [Goes panel navigation](../Goes/src/sidePanel.ts) · [Goes responsive behavior](../Goes/src/renderer.ts)

#### Workspace layout

```text
Wide layout

┌─────────────────┬────────────────────────────┬─────────────────────┐
│ Games           │ Match · seats · turn       │ Game · History      │
│ New game        │                            │ Analysis · Chat     │
│ Local / online  │           Board            │                     │
│ Import game     │                            │ Active panel        │
│ Help / Account  │ Move controls · View       │                     │
│                 │ Review navigation          │                     │
│                 │ Command input and feedback │                     │
└─────────────────┴────────────────────────────┴─────────────────────┘

Compact play view

┌────────────────────────────────┐
│ Games       Match      Panels   │
│ Seats · turn · clocks           │
│                                 │
│             Board               │
│                                 │
│ Move controls   View   More     │
│ Review navigation       Live    │
│ Command input             Run   │
└────────────────────────────────┘
```

| Region | Contents and behavior |
| --- | --- |
| Games sidebar | New Game, active local and online games, pending invitations, and game file import. New Game opens the ruleset and board presets, seat setup, and board preview. The custom board editor includes rule settings and board-language help. Account and command reference stay accessible here. |
| Main board | Seat names, side to move, clocks when enabled, and live or review status. Keep the board centered in the space available after the controls, command bar, and panels are laid out. Use a restrained panel palette, clear focus and selection states, and board visuals appropriate to each game. |
| Game panel | **Game** shows settings, seats, scores or counts, and match actions. **History** shows the current line and alternatives. **Analysis** shows permitted results for the viewed node. **Chat** keeps its own log and composer. Each panel can be docked, hidden, or expanded for reading and editing. |
| Main controls | Keep **Finish**, **Pass**, and **Cancel selection** near the board when applicable. Put **Reset view** and **Lock rotation** in the View group. Keep rewind and resign accessible from the main area, with less frequent actions under **More** on compact screens. In review, expose **Rewind to this position** when eligible and **Live**. Allow normal move input where branch play is permitted. |
| Command bar | A labeled input with **Run**, Enter support, command history, completion, and a nearby result area. Show command help and examples without leaving the match. Route commands through the same actions and permission checks as buttons. Keep chat text separate. |

#### Responsive behavior

| Available space | Layout |
| --- | --- |
| Wide laptop or desktop window | Dock the game panel beside the board. Collapse the Games sidebar to a compact launcher or hide the game panel for more board space. Expand either panel for setup, history, or analysis. |
| Split window or tablet | Keep a single docked panel only while the panel and board both have usable widths. Move library navigation into a launcher. If a resize forces the panel out of the dock, collapse it into **Panels** and remember the selected tab for reopening. |
| Narrow portrait screen | Give the board the main column. **Games** and **Panels** open one overlay at a time. Use a bottom sheet for brief tasks and a full-screen panel for history, setup, or long forms. Return to the same board and draft when the panel closes. |
| Short landscape screen | Favor board height. Use a side overlay, compact control rows, and scrollable panel content. Keep active move controls and the command launcher reachable without covering the board. |

Choose the layout from the space available to the board and panels, including short windows and zoomed layouts. Use container dimensions, with touch-specific behavior selected from input capabilities. Keep buttons large enough to tap, allow toolbars to wrap, and send secondary controls to **More** before shrinking primary buttons. Preserve the selected match, viewed node, open tab, camera, and valid draft through resize or rotation. When typing on a phone, keep the input and its feedback above the on-screen keyboard and let the board reflow. Opening a full-screen panel keeps a visible route back to the board. Restore keyboard focus to its opener on close.

For games with many seats, the board header shows the active player and seat count. The **Game** panel shows the full roster with scores and clocks.

#### Board input and branch review

- **Moves.** Use the same Select and Finish interaction for pointer, keyboard, and AI. Let ordinary placement take one click or tap when selection determines the complete move. Go offers a color picker only when several stones are legal at the selected vertex. Chess exposes promotion options, checkers previews successive jumps, and Quantum Go shows the selected alternatives. Othello animates committed flips and reports forced passes in history. Gomoku previews the next color and opening choices during Swap2. Use the ruleset's action view to show legal targets and control Finish.
- **Board navigation.** All games share a perspective camera. Square and hex boards have planar tile meshes, and graph boards use the configured vertex coordinates and edges. Pieces have fixed dimensions in board units. WebGL resolves visibility and pointer selection using depth. A tap selects a target. Drag, pinch, and pointer cancellation leave the move draft untouched. Each orbit drag follows Goes and rotates around the camera's current axes. The view controls and keyboard navigation are available for every game. [Goes camera rotation](../Goes/src/camera.ts)
- **History and branches.** The History panel follows one path from the root to a leaf. Each row shows the chosen position alongside its siblings in tree order. Every position on the path is highlighted, and the board's current position has a stronger outline. Selecting a position shows its ancestors and follows the first child at each fork below it. The step and jump controls navigate the displayed path. **Live** opens the live position. Where variations are allowed, playing from a reviewed position adds or follows a branch and preserves the live position.
- **State and authority.** The UI receives the viewer's board projection, draft, action mask, and match updates. Presentation adapters translate those views to glyphs, annotations, and layout. The client can query the local runtime or request a permitted action view from the host. Discard replies for older revisions or draft prefixes. Clear stale drafts on live position changes and keep review on its selected node. A command, button, or board click submits through the same match contract.

Check representative viewport sizes in CSS pixels, including 320×568 and 844×390 for phones, 768×1024 for a tablet, and 1366×768 for a laptop. Also test split-window widths and browser zoom. Include a dense 19×19 board, a spatial graph, a branching review, and a multi-step move. Exercise pane toggling, device rotation, resizing with a draft open, opening and dismissing the software keyboard, and playing with keyboard controls. Verify the board, essential controls, and command entry remain reachable at each size.

### AI APIs

- **Agent.** A host requests a decision using the acting seat's observation, draft interface, and a time or search budget. The agent returns a structured decision or a complete sequence of Select and Finish actions. Identify the request by match ID, revision, live node, and seat. The host cancels obsolete work where possible and validates every response against that identity before submission.
- **Search.** A trusted simulator provides branches using the same rules and move input APIs as live play. Perfect-information search can branch from the current position. For games with hidden state, give the agent simulation access through beliefs or sampled positions consistent with its observation. The agent and evaluator receive only their permitted information. Search reads explicit decision, chance, and terminal states.
- **Evaluator.** Batch observations and drafts with their action masks and return next-action scores in action-ID order plus values in stable seat order. Search maps terminal results to the same per-seat utility targets that the evaluator predicts. Feature encoders and checkpoint metadata specify the supported inputs, action convention, and value targets. Search can also use a heuristic evaluator. Model inference and hardware-specific code live behind the evaluator interface. [KataGo C++ architecture](../KataGo/cpp/README.md)
- **Training.** Self-play produces game records and policy/value targets through the same decision and evaluation contracts. Encode inputs from the actor's observation at the time of the decision. Use resolved outcomes for value targets. Search settings, model choice, and output storage are runner configuration. Training and model export consume these artifacts independently of the game host. [Goes AI pipeline](../Goes/ai/Readme.md)

Keep simulated transitions in the search runtime's hot path. An external bot worker can load the shared rules runtime and receive one authorized search root per request. It can branch locally while inference requests are batched. The position contract permits shared immutable state or a reversible internal representation, provided branches behave as independent snapshots.

A separate analysis request can target a game-tree node where analysis is permitted. Return complete candidate decisions with search statistics and optional viewer-safe annotations, such as a Go ownership estimate keyed by vertex. Tag results with the requested node ID and keep analysis independent of the controller that submits a move. The UI can present next-action scores for the current draft and complete-move scores for position review. [Goes inference server](../Goes/ai/Readme.md#inference-server) · [KataGo analysis engine](../KataGo/docs/Analysis_Engine.md)

### First implementation and contract checks

The human-play roadmap starts with Chess and configurable Go in the headless runtime. The same rules support local and online play. The tests exercise multi-color Go turns, automatic passes, chess promotion, a Quantum Go measurement, and the Tetris Go group-size check. [Implementation roadmap](Roadmap.md)

| Boundary | Check |
| --- | --- |
| Board to game | Build the same seeded graph twice and verify identical vertex order. Change the camera or layout and verify the same moves and results. |
| Input to rules | Compare direct decisions with their Select/Finish sequences. Cover forced pass, castling, all four chess promotions, a compulsory checkers multi-jump, a repeated Quantum Go pair with a valid third site, and Tetris Go placements creating groups of four and five. |
| Rules to viewer | Compare the action and event views for positions that look identical to an actor. Verify that spectator views omit private information and unfinished selections. |
| Host to replay | Create two continuations from the same node and replay each independently. Replay a measurement with its recorded outcome. Retry an accepted submission and verify a single commit. Rewind past a Goes resignation and verify the carried resignation, the preserved old line, and the new revision. |
| Search to game | Given the same initial position, decisions, and sampled outcomes, verify that a search branch and live play reach the same status and result. Check that separate superko histories can produce different legal moves on an identical board. |

## Move formats

Use two representations of the same decision.

- A **structured move** groups a player's completed selections into typed fields for the rules engine.
- A **serialized action sequence** builds that move through two game-independent inputs. **Select** chooses a vertex on the board graph or an item in a finite option palette. **Finish** submits the move.

For example, selecting a vertex and finishing places a stone in Go. Selecting two vertices and finishing can propose two alternative locations in Quantum Go or relocate a piece in chess. The ruleset gives the selections their meaning.

### Structured move

The engine uses the same move record for every ruleset. A ruleset declares the fields it accepts, their cardinality, whether order matters, and which values the player can select. It can provide a typed view of the validated fields to its own code.

```ts
type MoveSelection =
  | { kind: "vertex"; id: VertexId }
  | { kind: "vertices"; ids: readonly VertexId[] }
  | { kind: "option"; id: OptionId };

type Move<Fields extends Readonly<Record<string, MoveSelection>>> = {
  readonly fields: Readonly<Fields>;
};
```

`VertexId` is stable within the constructed board graph and works without a geometric embedding. `OptionId` identifies a choice in the ruleset, such as a color or promotion piece. Field names describe the selection's role to rules code. They use the same value types and carry no AI action IDs.

For example, a placement can be stored as `{"fields":{"at":{"kind":"vertex","id":12},"stone":{"kind":"option","id":"red"}}}` when the board assigns that vertex ID and the ruleset exposes the red option.

| Move | Structured fields, shown as values |
| --- | --- |
| Place a red Go stone at D4 | `at: D4, stone: red` |
| Pass in Go | Empty fields |
| Propose A and B in Quantum Go | `sites: [A, B]` |
| Move a chess pawn from e2 to e4 | `squares: [e2, e4]` |
| Promote a pawn to a knight | `squares: [e7, e8], promotion: knight` |
| Capture twice in checkers | `squares: [b2, d4, f6]` |

The chess pair records the selected squares. The rules compute intermediate squares, including the squares traversed during castling. The input adapter can fill the `stone` field automatically when the Go continuation query leaves exactly one legal stone at the selected vertex. Quantum Go derives the stone color from the acting seat. Preserve selection order where it matters, as in chess. Normalize unordered sets such as Quantum Go sites by sorting distinct vertices in table order. A ruleset that allows several independent selections can use several fields of the same type.

The rules engine validates and applies the complete move against the current state. It derives the actor, captures, forced effects, score changes and next turn. Store the actor and complete move in the game record, along with any resolved chance outcomes required for replay. Match commands such as invitations or agreed rewinds have their own interface. An in-turn resignation or draw claim can be offered through the same option palette and routed to the corresponding command on Finish.

### Serialized actions

For a board with `N` vertices and at most `K` option slots in any selection phase, use `N + K + 1` AI action IDs.

| Integer ID | Input |
| --- | --- |
| `0 … N-1` | Select a vertex by index in the game's vertex table. |
| `N … N+K-1` | Select an option slot in the current palette. |
| `N+K` | Finish the current move. |

The vertex table, option slot layout and action format version are part of the game configuration. Keep `N` and `K` fixed throughout the game. With `K = 0` the option range is empty. A slot identifies a choice within its phase, so the AI receives the current phase and option meanings with its observation. Mask unavailable slots in place. A graph network can compute one logit per vertex with shared weights and use small heads for options and Finish. A fixed-shape network can pad the vertex and option ranges and map its slots to instance IDs.

The interaction adapter keeps a **draft** against the current committed state. After each Select, it returns the updated draft and the next action mask. It fills the appropriate structured field using the ruleset's selection schema. Finish is available exactly when the draft represents a complete permitted submission. It emits one structured move or in-turn command for the engine to apply. If the rules permit a pass, Finish on an empty draft submits the empty move.

- **Legality.** Enable a Select only if a permitted completion remains. A draft can offer Finish and more selections at the same time. For example, a two-site Quantum Go draft that repeats an earlier move can disable Finish while leaving legal three-site extensions available. The adapter can get viable selections from legal moves or query the rules for continuations directly. With hidden or uncertain state, positions that give the actor the same information must give the same mask for the same draft. The rules resolve submitted attempts at Finish.
- **Turn boundaries.** All selections in a draft belong to the same actor. They leave the board, move history and random state untouched. A running turn clock continues. Discard the draft if its base state changes before submission.
- **Bounds and round trip.** Each ruleset bounds the number of selections per move. Every accepted Select advances the draft toward completion. The canonical encoding selects unordered sites in vertex-table order and follows the schema's order for independent fields. Walking a canonical sequence from an empty draft produces exactly one decision and consumes its final Finish. Reject incomplete sequences and actions after Finish. A human UI can edit locally and submit the canonical sequence once the selection is complete.

### Worked examples

In the examples below, `select(x)` chooses a vertex or an option from the current palette.

| Game | Action sequence | What Finish submits |
| --- | --- | --- |
| Go | `select(D4) → finish` | Place the turn's stone at D4. |
| Goes with several legal colors at D4 | `select(D4) → select(red) → finish` | Place a red stone at D4. |
| Go pass | `finish` | Pass from an empty draft. |
| Quantum Go | `select(A) → select(B) → finish` or `select(A) → select(B) → select(C) → finish` | Place one stone with two or three alternative sites. |
| Tetris Go | `select(D4) → finish` | Place a stone where the variant's group-size rule allows it. |
| Chess | `select(e2) → select(e4) → finish` | Move the pawn from e2 to e4. |
| Chess underpromotion | `select(e7) → select(e8) → select(knight) → finish` | Move to e8 and promote to a knight. |
| Checkers double jump | `select(b2) → select(d4) → select(f6) → finish` | Capture the pieces on c3 and e5 in one move. |
| Othello | `select(c4) → finish` | Place a disc and flip the bracketed discs. |
| Gomoku | `select(H8) → finish` | Place the current color's stone at H8. |
| Gomoku with Swap2 | `select(H8) → select(H9) → select(I8) → finish` | Submit the opening black, white, and black stones in order. |

Boards indexes standard chess squares by rank with `a1 = 0`. Its option slots are queen, rook, bishop, knight, and claim draw, in that order. The underpromotion sequence is `[52, 60, 67, 69]`.

### Ruleset coverage

- **Goes.** Selection works on every configured finite graph. The turn list determines the actor and offered colors. Keep the turn-list index in the position because the same seat can appear more than once, and Goes' situational superko checks the turn-list index as well as occupancy. Rules enforce protection, friendliness, placement limits, superko and suicide. In forced-pass mode, offer Pass only when every offered color has no legal placement. Apply Pass through the rules as it can capture stones in Goes. Scoring modes, color-to-player credit, komi, ply limits and passes inserted for resigned players also belong to the rules. An out-of-turn resignation can enter through the match interface. [Goes rules](../Goes/Readme.md) · [Goes board state](../Goes/shared/boardState.ts)
- **Quantum Go.** In the v1.6 rules, a move chooses two or three distinct alternative sites. The rules handle branching, repeat checks, involuntary passes, capture measurements and final collapse. The entangled-pair version uses the same two selections and a different measurement trigger. The AI chooses sites. Search represents random outcomes with chance nodes or sampling. [Quantum Go v1.6 rules](https://quantumgo.net/quantum_go_v1.6.pdf) · [Entangled-pair Quantum Go](https://arxiv.org/abs/1603.04751)
- **Tetris Go.** The documented variant forbids placements that create a connected group of exactly four stones, so it reuses the Go move and adds a legality check. A block-placement variant can also use this interface by selecting a shape, an orientation and an anchor vertex before Finish. The rules expand that selection to occupied vertices. [Tetris Go rule and implementation discussion](https://forums.online-go.com/t/collective-development-of-a-server-for-variants/43682?page=6)
- **Chess.** Ordinary captures, en passant and castling all use the same ordered pair. Standard castling selects the king's starting and ending squares. Chess960 castling selects the king and its rook and records the chosen side. The rules supply the rook move, en passant capture, check and termination. Require a promotion option before Finish when a pawn reaches the last rank. A draw claim uses an option plus Finish, with the usual square and promotion selections when the player declares an intended move. The rules adjudicate the claim. [FIDE Laws of Chess, Articles 3 and 9](https://handbook.fide.com/chapter/E012023)
- **Checkers (English draughts).** Store the starting square followed by the ordered landing squares. When a capture exists, the rules offer only capturing continuations and require the same piece to complete its jumps. Crowning ends the move for a man that reaches the king row. The action vocabulary is unchanged as the draft grows. International draughts can use the same ordered selection format with its own board, king mobility, and maximum-capture rule. [WCDF rules, §§1.15–1.21](https://wcdf.net/rules/rules_of_checkers_english.pdf#page=4) · [FMJD variants](https://www.fmjd.org/variants/)
- **Othello.** Store the chosen square. The rules scan the board's directional lines, allow a placement only if it brackets opposing discs, and flip every bracketed line. Resolve a forced pass as an automatic rule transition when only the other player can move. End the game when neither player can move. [World Othello Federation rules](https://www.worldothello.org/about/about-othello/othello-rules/official-rules/english)
- **Gomoku.** Ordinary play stores one intersection. The rules evaluate lines through that intersection, with the win condition set by the variant, such as exactly five or at least five. Swap2 uses an ordered list of intersections for multi-stone openings. The palette lets the second player choose a color or enter a two-stone extension, after which the first player chooses a color. The rules track seat-to-color assignment independently of who occupies each seat. [RIF Gomoku rules, Articles 1–3](https://gomoku.renju.net/gomokurules/) · [Freestyle and standard Gomoku rules](https://shixilin.com/games/lianzhu/en/rules)

### AI search and training

KataGo uses one policy slot per board intersection plus pass. Goes uses one slot per stone kind and vertex plus pass. The proposed interface retains a policy slot per vertex and handles color through a separate selection when needed. A 19×19 board has 7,775,940 distinct unordered triples before legality checks. Selecting the next vertex uses 361 slots. Computing the mask still requires a ruleset-specific continuation check. [KataGo policy indexing](../KataGo/cpp/neuralnet/nninputs.h) · [Goes policy head](../Goes/ai/Readme.md#policy-head-and-action-space)

Search can traverse draft states or use the action policy to propose complete moves. The probability of a complete canonical sequence is the product of its conditional next-action probabilities. Intermediate selections belong to one actor and do not count as plies. Follow the rules engine for player changes, chance and rewards after Finish. For training, use outgoing visit counts at each draft, or encode complete moves and sum their visit counts by the next action at each shared prefix. A forced single action can be advanced without another policy evaluation.

Start with tree search. A search graph can share positions when their future rule transitions are equivalent. The ruleset has to account for the actor, repetition history, move limits, and any pending chance state. A search over action prefixes also includes the draft in its identity. Search in a game that permits cycles needs a cycle policy consistent with that game's rules. [KataGo's Monte Carlo Graph Search notes](../KataGo/docs/GraphSearch.md)

