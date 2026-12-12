# Architecture

Goes provides a reference for the capabilities Boards should support. A user can build a board, configure a ruleset, assign seats to humans or bots, and play locally or online. Hosted matches can support invitations, spectators, chat, reconnects, resignations, agreed rewinds, and finished-game review. The same game can run headlessly for search, self-play, and engine matches.

The main design choice is to share one rules implementation across live play, replay, and AI simulation. A game module supplies the rules, move selection schema, and player views. Board construction, match hosting, rendering, search, and model training use those contracts.

The human-play implementation starts in the game catalog. Each game implements the Rust [Game trait](src/engine/game.rs). One TypeScript [adapter](src/engine/adapter.ts) exposes `Rules` and `MoveInput` to both hosts. `GameTree` stores those moves and resolved rule events. `MatchSession` adds the live cursor, revision, and clock. The browser depends on `MatchAccess` for local and online play. The Node server uses the same session and keeps authorization, storage, and the network stream in separate modules. [Game catalog](src/games/catalog.ts) · [Rules API](src/core/rules.ts) · [Move input](src/core/move.ts) · [Game tree](src/core/game-tree.ts) · [Match session](src/match/session.ts) · [Browser match interface](src/web/match-access.ts)

The shared setup dialog owns match settings such as clocks and online seat assignment. Each game's setup adapter reads its own fields and returns a typed game configuration. The dialog prepares one validated configuration for the preview and Start, and invalidates it as soon as a game field changes. [Setup contract](src/web/setup/fields.ts) · [Go setup](src/games/go/web/setup.ts)

## Module boundaries

| Module | Owns | Exposes |
| --- | --- | --- |
| Board | Graph construction, validation, stable vertex IDs, optional layout | A versioned board definition with ordered vertices, edges, and metadata. Rules may use named edge relations or coordinates where geometry matters, such as chess ranks and files. Renderers consume layout separately. |
| Game | Typed rules configuration, complete position and rule history, move legality, transitions, scoring, and visibility | A pure rules API over opaque positions and a projection for each player or spectator. |
| Move input | The draft and the translation between structured moves and AI action IDs | Initialize a draft, inspect its choices, and step it. A game supplies the selection schema and continuation queries. |
| Game record | Persistent game tree, branch ancestry, and replay | Read a position or its continuations, append a validated variation, and replay a selected line. |
| Match | Seat assignment, authority, clocks, live branch, and coordination | Start or join a match, submit a decision, request a match command, and subscribe to a permitted view. |
| AI | Decision selection, search, feature encoding, inference, self-play, and training | An agent interface for play and an evaluator interface for batched policy and value predictions. |
| App and adapters | Board editor and rendering, local hosting, network transport, accounts, bot workers, and storage | Configured entry points for local play, online play, and headless runs. |

The [Rust graph module](src/engine/graph.rs) validates vertices, normalizes undirected edges and builds sorted adjacency lists. It supplies rectangular, cylindrical, toroidal and hexagonal grids. TypeScript defines the [graph data shapes](src/core/board.ts) used for construction and display. Rust generates grid labels. [Grid helpers](src/core/grid.ts) support coordinate lookup and rectangular layout detection in the UI.

Construction runs before a match begins and yields a fixed vertex table for that match. A game definition pins the resolved board, ruleset ID and version, validated rules options, and move-input version. Seat assignment, time controls, and hosting policy belong to match setup. Persist the resolved board or a versioned constructor and seed that reproduce its exact vertex ordering.

Graph construction accepts up to 16,384 vertices. Go also bounds the seat-by-stone placement table at one million entries before allocating default limits. Online rooms apply their own smaller limits.

The [Rust Cleg compiler](src/core/cleg/mod.rs) implements the board language adapted from [Goes](../Goes/shared/clegEval.ts) revision `515d8d00ff6efa280737ee9cd841b2baeb34ecd7`. It [parses and checks](src/core/cleg/syntax/) the entire program before [evaluation](src/core/cleg/eval.rs). The [built-ins](src/core/cleg/builtins.rs) compose [constructors](src/core/cleg/boards/), [modifiers](src/core/cleg/modifiers/) and [products](src/core/cleg/products.rs). Construction and Dots and Boxes face selection share [selectors](src/core/cleg/selectors/) that traverse sorted sparse adjacency. Each evaluation has its own work budget and seeded random stream. The order of vertices and faces matters for replay.

The [TypeScript adapter](src/core/cleg/index.ts) submits source and seed to a [board builder](src/engine/construction.rs) independent of live game sessions and returns the resolved graph or ordered face boundaries. When a program needs a font, the host reads the requested bundled file, passes the bytes directly to the builder and retries with the same seed. Rust [rasterizes the glyph outlines](src/core/cleg/fonts.rs) on both targets.

The game catalog resolves defaults and freezes an owned copy of the match configuration. Boards JSON records include the record, rules, and action versions. A full snapshot must match the resolved definition and supported versions before it can update an existing session. [Game definitions](src/games/definition.ts) · [Match session](src/match/session.ts)

A ruleset validates its board requirements at setup. Go and Quantum Go share liberty, capture, scoring and history code. Quantum Go stores alternative positions and defines its own measurements. Chess can require the standard square set and rank/file metadata. Keep reusable mechanics close to the games that share them, and extract a shared contract when their semantics agree. [Goes configuration and gameplay](../Goes/Readme.md)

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

## Repository layout and interfaces

- **Give each game one directory.** Under `src/games/<game>/`, keep portable rules, configuration, and record formats alongside the adapters that game supplies. Go's directory includes browser setup and presentation in `web/`, online limits in `server/`, and command-line setup and import in `terminal/`. [Go](src/games/go/) · [Record format contract](src/games/record-format.ts)
- **Keep dependencies directed toward shared contracts.** Rules depend on the portable core. Adapters depend on game rules and the contracts of their own host. Each host's registry selects its adapters. Shared rendering, HTTP, and terminal utilities live with the hosts that own them. [Browser setup registry](src/web/setup-registry.ts) · [Online validation registry](src/server/online-games.ts) · [Terminal registry](src/terminal/games.ts)
- **Give state one owner.** Use typed values and explicit operations across module boundaries. Validate external inputs at their entry points. When changing an interface across layers, identify its owner and callers and verify the handoff. [Pre-production policy](Roadmap.md#code-quality)

## Build and hosting

The [Rust crate](src/engine/lib.rs) builds as a Node-API addon for the server and terminal, and as a WebAssembly module for browsers. The [host protocol](src/engine/runtime.rs) uses JSON requests and replies. Each engine instance holds the game definition and an append-only store of immutable positions. A TypeScript tree node holds a position handle scoped to that instance. A failed replay or automatic continuation rolls the store and tree back together. Records contain moves and chance outcomes, so a new instance can reconstruct the branches without sharing handles.

The browser, server, game tree, record adapters and match sessions use TypeScript. The online server stores accounts, sessions, and immutable game definitions in SQLite. It appends game-tree nodes in the same transaction as the live position and request receipt. After the initial snapshot, clients can receive new nodes and updated match information.

The [build script](scripts/build-engine.mjs) compiles the two Rust targets and runs wasm-bindgen before TypeScript compilation. The browser bundle uses esbuild and loads `/build/boards_bg.wasm` before opening a game. The server serves the static assets with compression and cache validation. [esbuild](https://esbuild.github.io/)

## Board presentation

Rules expose the graph, the viewer's position, and the available actions. In the browser, setup previews and live play select a board presenter from the same registry. The presenter prepares the static geometry and any glyphs for that board. For each position, it uses the visible pieces, available vertices, draft, and focus to produce a world-space scene. Rendered objects can carry a vertex ID for picking, and the presenter can supply game-specific accessibility descriptions. [Rules API](src/core/rules.ts) · [Presenter registry](src/web/board-presenters.ts) · [Scene and presenter contracts](src/web/board/scene.ts)

Each game keeps its presentation in `src/games/<game>/web/board.ts`. Go owns stone geometry and hoshi, Chess derives its prism silhouettes and top artwork from the same piece images, and Othello owns disc flips. Presenters compose shared functions in `src/web/board/` for graph edges, square and hex tiles, piece meshes, and vertex highlights. Hexagonal Chess uses the same tile helper as Hex. [Go presenter](src/games/go/web/board.ts) · [Chess artwork and attribution](src/games/chess/web/artwork/LICENSE.md) · [Othello presenter](src/games/othello/web/board.ts) · [Shared surfaces](src/web/board/surfaces.ts)

Each presenter chooses how to highlight keyboard focus, selections, and marked vertices. Chess, Checkers, and Othello recolor selected tiles. Checkers highlights only the moving disc's current square during a jump sequence. Go and Dots and Boxes use one ring on planar layouts and three perpendicular rings centered on the vertex for spatial layouts. The layout checks whether the projected points lie in a plane before camera rotation. [Highlight geometry](src/web/board/highlights.ts) · [Shared vertex rendering](src/web/board/vertex-scene.ts)

The shared board layer in `src/web/board/` owns camera and input handling, accessibility controls, WebGL drawing, and depth-based picking. It receives the selected presenter from the browser and draws the scene it prepares. A click or tap returns a vertex ID to the existing move-input flow. The surface schedules animation frames, and each presenter defines its own transitions. [Board surface](src/web/board/surface.ts) · [WebGL renderer](src/web/board/webgl.ts)

Camera movement updates a shared CSS transform for the [accessibility controls](src/web/board/accessibility.ts) using the same matrix as WebGL. Buttons keep their board-space coordinates until their anchors move. Arrow keys project the anchors on demand to determine the next vertex in screen space.

The [WebGL instance layers](src/web/board/instance-layer.ts) group objects by mesh and visibility for drawing and picking. A prepared board keeps its vertex arrays and instance buffers across frames, including when a highlight temporarily disappears. Each update draws active batches in first-use order and uploads their current instances into reusable storage. A larger batch grows its storage, and replacing the prepared board releases the old batches.

Presenters declare whether their geometry supports an editable projection. The projection editor owns the matrix for each match in the tab. Layout validates all three rows against the graph's embedding dimension before using the matrix for geometry and picking. [Presenter contract](src/web/board/scene.ts) · [Projection editor](src/web/board/projection-editor.ts) · [Board layout](src/web/board/layout.ts)

## Design rationale

- **Rules stay portable.** Goes maintains game rules in TypeScript and C++. Boards uses one rules implementation behind the game API so legality, chance, and replay agree across clients and bots. Each runtime can optimize branching behind the same position contract. [Goes' C++ and TypeScript differences](../Goes/ai/Readme.md#differences-from-the-typescript-engine)
- **Configuration follows ownership.** Goes' `GameConfig` groups the board program, Go rules, and player slots. Boards gives board construction, ruleset configuration, and seat assignment independent schemas. A match references the first two through its game definition and manages its own occupants. This lets a ruleset or host evolve without editing every game's configuration model. [Goes game configuration](../Goes/shared/gameConfig.ts)
- **The application owns connections.** Goes creates its server connection in the renderer module. In Boards, the application wires a local or network match client into the UI. The same board screen can render a live match, an offline game, or a replay from its view contract. [Goes renderer](../Goes/src/renderer.ts)
- **Worker placement is a deployment decision.** Goes starts a process per AI-assisted match, and its inference requests carry move history for state reconstruction. Boards' agent API is scoped to an authorized search root and revision. A host can update a resident worker or reconstruct a root from a snapshot when needed. Choose in-process execution, a worker pool, or process isolation based on throughput and failure isolation. Evaluator batching can span independent searches that use compatible models. [Goes hosting](../Goes/Readme.md) · [Goes inference server](../Goes/ai/Readme.md#inference-server)

Preserve behaviors such as turn-list-sensitive superko and permanent resignation in the Goes-compatible rules profile. Each ruleset owns its own turn schedule, visibility, and rewind semantics.

## Game and move input APIs

Each game defines its structured move fields and the validated choice used by its rules. The tree calls `input.decode` for actions or `input.validate` for structured moves, including replay. Play and notation consume that same choice. Records store only the canonical move. The result kind drives scoring and export. Winners identify a sole winner, tied leaders, or a draw when empty. Display text can change independently of the kind and numeric margin.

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

interface GameRules<Config, Position, Choice extends MoveChoice, View, Outcome> {
  initial(board: BoardDefinition, config: Config): Position;
  status(position: Position): Status;
  view(position: Position, viewer: Viewer): View;
  randomMove(position: Position, seed: number): Choice["move"] | null;
  play(position: Position, choice: Choice): Position;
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

## Game tree and replay

Store each game as a rooted tree. The root holds the initial game definition. Each child has a stable node ID, one parent, and the decision or rule transition that reached it, including any resolved chance outcome. A node can have multiple children. For example, the chess position after `1. e4` can have children for both `1…e5` and `1…c5`. Further decisions extend either child independently.

- **Read and replay.** Each live node refers to a stored Rust position. Loading a record rebuilds the positions by playing each event from its recorded parent. `children(nodeId)` lists available continuations. Two nodes with the same board layout can have different superko history, repetition counts, or castling rights.
- **Create a variation.** Playing a different move from a reviewed position adds a child and preserves its siblings. Repeating a move follows its existing child and any recorded forced moves or chance outcomes. If an imported record has several matching children, play follows the first in tree order.
- **Play a live line.** A match points at one live node in the tree. A successful submission advances that pointer along an existing or new continuation. Reviewing or exploring a variation leaves the live pointer alone. Multiple live matches can continue from different nodes with their own seats, clocks, and revisions.

A path through a saved game tree is a line. The AI can analyze any permitted node using its position and history. Search can create temporary branches or share equivalent positions internally. Saving a variation is an explicit game-record operation.

### Generalized Go positions

Each position holds a [`GoAlgoState`](src/games/go/algo.rs) with occupancy, group membership, distinct empty liberties and the neighboring stones of other colors. The game supplies one immutable graph. Placing a stone merges adjacent groups of its color. A capture selects all eligible groups before releasing any liberties. Unchanged groups are shared across positions. The [rules layer](src/games/go/movement.rs) applies each turn's friendly and protected colors, placement limits and suicide policy.

Each Go position keeps its legal placements and pass availability, including after play continues down a branch. A placement stores its site, color and self-capture flag. Move generation examines neighboring groups and uses temporary occupancy for repetition checks. It builds a successor only when the move is played. Quantum Go shares the board mechanics and checks the selected sites in each world before committing any outcomes.

The [history manager](src/games/go/history.rs) assigns IDs to exact occupancies within one game. Situational superko includes the next turn-list slot in the key, even when two slots name the same player. Ordered maps compare the full contents without hashing. Candidate lookups never insert keys. A previously unseen key cannot repeat. For a known ID, simple ko compares against the predecessor and superko checks a [persistent set](src/games/go/id_set.rs) containing the root through the current position on this branch. Separate tree nodes can share a repetition ID and have different legal moves.

Boards checks ko and superko against the final occupancy after all captures and any self-capture. This includes groups that already lacked liberties at turn start. An opposing capture can restore a liberty and save such a group. Goes checks for repetition earlier, before resolving those groups. Passes bypass the check and record the resulting position. A failed replay discards keys introduced by the rolled-back positions. Repetition IDs are internal to the Rust instance and are rebuilt on replay.

## Match and client API

- **Assign seats.** A room starts with one entry per ruleset seat. The server resolves every invitation before saving or publishing the room. A guest can take one public seat or accept all their reservations together. Hosts can assign themselves several seats. Once all seats are filled, the server applies any shuffle and starts the clock. The match authorizes a decision against the account’s set of seats and requires an explicit seat for resignation. [Setup and protocol](src/match/protocol.ts) · [Seating](src/server/seating.ts)

- **Submit.** The host accepts `submit(matchId, expectedRevision, requestId, decision)`. An authenticated retry of the same request returns its recorded result before the stale-revision check for new submissions. For a new request, validate the authorized seat, deadline, and current revision. Decode a complete action sequence to the same decision type as a direct structured submission. Apply the same schema and submission checks to both forms, then resolve immediate chance and forced effects. Commit the new nodes, live pointer, revision, and request result together before publishing a filtered update. Competing submissions against one revision cannot both apply.
- **Subscribe.** Supply a viewer-specific snapshot followed by stream updates. A reconnect resumes from a valid cursor or takes a fresh snapshot. The stream cursor tracks delivery, including match events such as chat. The game revision identifies the state a decision targets. A commit can contain several rule transitions, such as a move followed by forced passes. Use stable history references for individual positions available to review. Countdown display updates leave the revision alone. A timeout or another authoritative change that invalidates a decision advances it.
- **Track games.** One event stream per tab carries personalized activity cards for hosted, played, invited, and followed games. The open online game also receives tree and chat updates on this stream. On reconnect the server sends the active list again. A separate archive query filters finished games by account and visibility before paging. Following changes only the follower’s subscription. [Directory](src/server/match-directory.ts) · [Streams](src/server/events.ts)
- **Chat.** Local matches own an in-memory log. The server appends numbered messages in SQLite, separately from the game tree. A fresh snapshot includes the latest 50 messages. Earlier pages use an inclusive message number and the same access check as the game. Stream updates carry the latest message number independently of the game revision. [Records](src/server/room-records.ts) · [Chat interface](src/web/match-access.ts)
- **Rewind.** The requester can name an earlier playable node or omit the target to find the parent of their latest voluntary move on the live branch. The match pauses play and requests one vote from each other account with a non-resigned seat. Each vote identifies the proposal so several accounts can respond concurrently. An accepted rewind records the target node, updates the live pointer, and creates a new match revision. Preserve the previous continuation as a variation. If restoration changes rule state, such as carrying over a permanent Goes resignation and applying forced passes, record those changes on a new branch from the target so the original node still replays faithfully.
- **Replay.** Store the initial game definition, submitted structured decisions, rule-visible controls, and resolved chance outcomes in a versioned record. A permitted attempt that becomes a pass still records the submitted decision. Record clock changes when they are part of the review record. Apply viewer permissions to replay, history, and live updates. The host retains private positions and authoritative events. Transport schemas and storage formats live at the adapter boundary.

A headless runner, in-process local host, and network host can use this contract. Human and AI decisions take the same validation path.

## User interface

Use a board-first workspace for local games, online play, spectating, and replay. Keep direct board controls, command entry, and docked or expanded panels. **Focused** mode hides the panels and secondary controls within the current browser window. The workspace restores the previous layout and keyboard focus on exit. Organize the panels by task so players can keep playing while opening history or chat, and give longer tasks such as editing a custom board the space they need. [Goes layout and controls](../Goes/index.html) · [Goes panel navigation](../Goes/src/sidePanel.ts) · [Goes responsive behavior](../Goes/src/renderer.ts)

### Workspace layout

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
| Main controls | Keep **Finish**, **Pass**, and **Cancel selection** near the board when applicable. Put **Reset view** and **Lock board view** in the View group. Keep rewind and resign accessible from the main area, with less frequent actions under **More** on compact screens. In review, expose **Rewind to this position** when eligible and **Live**. Allow normal move input where branch play is permitted. |
| Command bar | A labeled input with **Run**, Enter support, command history, completion, and a nearby result area. Show command help and examples without leaving the match. Route commands through the same actions and permission checks as buttons. Keep chat text separate. |

### Responsive behavior

| Available space | Layout |
| --- | --- |
| Wide laptop or desktop window | Dock the game panel beside the board. Collapse the Games sidebar to a compact launcher or hide the game panel for more board space. Expand either panel for setup, history, or analysis. |
| Split window or tablet | Keep a single docked panel only while the panel and board both have usable widths. Move library navigation into a launcher. If a resize forces the panel out of the dock, collapse it into **Panels** and remember the selected tab for reopening. |
| Narrow portrait screen | Give the board the main column. **Games** and **Panels** open one overlay at a time. Use a bottom sheet for brief tasks and an expanded panel for history, setup, or long forms. Return to the same board and draft when the panel closes. |
| Short landscape screen | Favor board height. Use a side overlay, compact control rows, and scrollable panel content. Keep active move controls and the command launcher reachable without covering the board. |

Choose the layout from the space available to the board and panels, including short windows and zoomed layouts. Use container dimensions, with touch-specific behavior selected from input capabilities. Keep buttons large enough to tap, allow toolbars to wrap, and send secondary controls to **More** before shrinking primary buttons. Preserve the selected match, viewed node, open tab, camera, and valid draft through resize or rotation. When typing on a phone, keep the input and its feedback above the on-screen keyboard and let the board reflow. Expanding a panel keeps a visible route back to the board. Restore keyboard focus to its opener on close.

For games with many seats, the board header shows the active player and seat count. The **Game** panel shows the full roster with scores and clocks.

### Board input and branch review

- **Moves.** Use the same Select and Finish interaction for pointer, keyboard, and AI. Let ordinary placement take one click or tap when selection determines the complete move. Go offers a color picker only when several stones are legal at the selected vertex. Chess exposes promotion options, checkers previews successive jumps, and Quantum Go shows the selected alternatives. Othello animates committed flips and reports forced passes in history. Gomoku previews the next color and opening choices during Swap2. Use the ruleset's action view to show legal targets and control Finish.
- **Board navigation.** All games share a perspective camera. Square and hex boards have planar tile meshes, and graph boards use the configured vertex coordinates and edges. Pieces have fixed dimensions in board units. WebGL resolves visibility and pointer selection using depth. A tap selects a target. Drag, pinch, and pointer cancellation leave the move draft untouched. Each orbit drag follows Goes and rotates around the camera's current axes. The view controls and keyboard navigation are available for every game. [Goes camera rotation](../Goes/src/camera.ts)
- **History and branches.** The History panel follows one path from the root to a leaf. It renders up to 25 rows at a time, starting at the leaf and working back toward the root. Each row shows the chosen position alongside its siblings in tree order. Every position on the path is highlighted, and the board's current position has a stronger outline. Paging changes only the visible rows. Selecting a position shows its ancestors and follows the first child at each fork below it. Step and jump controls follow the selected line and reveal the corresponding page. **Live** opens the live position. Where variations are allowed, playing from a reviewed position adds or follows a branch and preserves the live position.
- **Local random self-play.** The browser and terminal share [a batch loop](src/match/self-play.ts). For each decision the host supplies a fresh seed. Rust samples a complete move, accounting for different numbers of continuations per selection. Go samples legal site and stone combinations before considering a pass. Chess plays board moves and leaves optional draw claims to humans. The match submits the sampled move through its usual revision, clock and tree logic. Recorded moves and chance outcomes suffice for replay. Only local matches expose this command. The browser spends about 8 ms per animation frame on decisions, finishing any move already underway. It updates the board and turn information between batches and refreshes history and side panels on stop.
- **State and authority.** The UI receives the viewer's board projection, draft, action mask, and match updates. Presentation adapters translate those views to glyphs, annotations, and layout. The client can query the local runtime or request a permitted action view from the host. Discard replies for older revisions or draft prefixes. Clear stale drafts on live position changes and keep review on its selected node. A command, button, or board click submits through the same match contract.

Check representative viewport sizes in CSS pixels, including 320×568 and 844×390 for phones, 768×1024 for a tablet, and 1366×768 for a laptop. Also test split-window widths and browser zoom. Include a dense 19×19 board, a spatial graph, a branching review, and a multi-step move. Exercise pane toggling, device rotation, resizing with a draft open, opening and dismissing the software keyboard, and playing with keyboard controls. Verify the board, essential controls, and command entry remain reachable at each size.

## AI APIs

The plan is to run Monte Carlo tree search and self-play in native Rust, batch model evaluations, and use Python with PyTorch for training and model export.

- **Agent.** A host requests a decision using the acting seat's observation, draft interface, and a time or search budget. The agent returns a structured decision or a complete sequence of Select and Finish actions. Identify the request by match ID, revision, live node, and seat. The host cancels obsolete work where possible and validates every response against that identity before submission.
- **Search.** A trusted simulator provides branches using the same rules and move input APIs as live play. Perfect-information search can branch from the current position. For games with hidden state, give the agent simulation access through beliefs or sampled positions consistent with its observation. The agent and evaluator receive only their permitted information. Search reads explicit decision, chance, and terminal states.
- **Evaluator.** Batch observations and drafts with their action masks and return next-action scores in action-ID order plus values in stable seat order. Search maps terminal results to the same per-seat utility targets that the evaluator predicts. Feature encoders and checkpoint metadata specify the supported inputs, action convention, and value targets. Search can also use a heuristic evaluator. Model inference and hardware-specific code live behind the evaluator interface. [KataGo C++ architecture](../KataGo/cpp/README.md)
- **Training.** Self-play produces game records and policy/value targets through the same decision and evaluation contracts. Encode inputs from the actor's observation at the time of the decision. Use resolved outcomes for value targets. Search settings, model choice, and output storage are runner configuration. Training and model export consume these artifacts independently of the game host. [Goes AI pipeline](../Goes/ai/Readme.md)

Keep simulated transitions in the search runtime's hot path. An external bot worker can load the shared rules runtime and receive one authorized search root per request. It can branch locally while inference requests are batched. The position contract permits shared immutable state or a reversible internal representation, provided branches behave as independent snapshots.

A separate analysis request can target a game-tree node where analysis is permitted. Return complete candidate decisions with search statistics and optional viewer-safe annotations, such as a Go ownership estimate keyed by vertex. Tag results with the requested node ID and keep analysis independent of the controller that submits a move. The UI can present next-action scores for the current draft and complete-move scores for position review. [Goes inference server](../Goes/ai/Readme.md#inference-server) · [KataGo analysis engine](../KataGo/docs/Analysis_Engine.md)

## First implementation and contract checks

The human-play roadmap starts with Chess and configurable Go in the headless runtime. The same rules support local and online play. The tests exercise multi-color Go turns, automatic passes, chess promotion, and a Quantum Go measurement. [Implementation roadmap](Roadmap.md)

| Boundary | Check |
| --- | --- |
| Board to game | Build the same seeded graph twice and verify identical vertex order. Change the camera or layout and verify the same moves and results. |
| Input to rules | Compare direct decisions with their Select/Finish sequences. Cover forced pass, castling, all four chess promotions, a compulsory checkers multi-jump, and a repeated Quantum Go pair with a valid third site. |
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
- **Chess.** Ordinary captures, en passant and castling all use the same ordered pair. Standard castling selects the king's starting and ending squares. Chess960 castling selects the king and its rook and records the chosen side. The rules supply the rook move, en passant capture, check and termination. Require a promotion option before Finish when a pawn reaches the last rank. A draw claim uses an option plus Finish, with the usual square and promotion selections when the player declares an intended move. The rules adjudicate the claim. [FIDE Laws of Chess, Articles 3 and 9](https://handbook.fide.com/chapter/E012023)
- **Checkers (English draughts).** Store the starting square followed by the ordered landing squares. When a capture exists, the rules offer only capturing continuations and require the same piece to complete its jumps. Crowning ends the move for a man that reaches the king row. The action vocabulary is unchanged as the draft grows. International draughts can use the same ordered selection format with its own board, king mobility, and maximum-capture rule. [WCDF rules, §§1.15–1.21](https://wcdf.net/rules/rules_of_checkers_english.pdf#page=4) · [FMJD variants](https://www.fmjd.org/variants/)
- **Othello.** Store the chosen square. The rules scan the board's directional lines, allow a placement only if it brackets opposing discs, and flip every bracketed line. Resolve a forced pass as an automatic rule transition when only the other player can move. End the game when neither player can move. [World Othello Federation rules](https://www.worldothello.org/about/about-othello/othello-rules/official-rules/english)
- **Gomoku.** Ordinary play stores one intersection. The rules check lines through that intersection against the configured `winLength` (default 5). Freestyle accepts longer lines, while exact and Swap2 require the specified length. Swap2 uses an ordered list of intersections for multi-stone openings. The palette lets the second player choose a color or enter a two-stone extension, after which the first player chooses a color. If an opening placement completes a line, the rules remember the first winning color until the players choose colors and the winning seat is known. [RIF Gomoku rules, Articles 1–3](https://gomoku.renju.net/gomokurules/) · [Freestyle and standard Gomoku rules](https://shixilin.com/games/lianzhu/en/rules)

### AI search and training

KataGo uses one policy slot per board intersection plus pass. Goes uses one slot per stone kind and vertex plus pass. The proposed interface retains a policy slot per vertex and handles color through a separate selection when needed. A 19×19 board has 7,775,940 distinct unordered triples before legality checks. Selecting the next vertex uses 361 slots. Computing the mask still requires a ruleset-specific continuation check. [KataGo policy indexing](../KataGo/cpp/neuralnet/nninputs.h) · [Goes policy head](../Goes/ai/Readme.md#policy-head-and-action-space)

Search can traverse draft states or use the action policy to propose complete moves. The probability of a complete canonical sequence is the product of its conditional next-action probabilities. Intermediate selections belong to one actor and do not count as plies. Follow the rules engine for player changes, chance and rewards after Finish. For training, use outgoing visit counts at each draft, or encode complete moves and sum their visit counts by the next action at each shared prefix. A forced single action can be advanced without another policy evaluation.

Start with tree search. A search graph can share positions when their future rule transitions are equivalent. The ruleset has to account for the actor, repetition history, move limits, and any pending chance state. A search over action prefixes also includes the draft in its identity. Search in a game that permits cycles needs a cycle policy consistent with that game's rules. [KataGo's Monte Carlo Graph Search notes](../KataGo/docs/GraphSearch.md)

