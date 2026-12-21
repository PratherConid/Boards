# Architecture

Goes provides a reference for the capabilities Boards should support. A user can build a board, configure a ruleset, assign seats to humans or bots, and play locally or online. Hosted matches can support invitations, spectators, chat, reconnects, resignations, agreed rewinds, and finished-game review. The same game can run headlessly for search, self-play, and engine matches.

The main design choice is to share one rules implementation across live play, replay, and AI simulation. A game module supplies the rules, move selection schema, and player views. Board construction, match hosting, rendering, search, and model training use those contracts.

The human-play implementation starts in the game catalog. Each game implements the Rust [Game trait](src/engine/game.rs). One TypeScript [adapter](src/engine/adapter.ts) exposes `Rules` and `MoveInput` to both hosts. `GameTree` stores those moves and resolved rule events. `MatchSession` adds the live cursor, revision, and clock. The browser depends on `MatchAccess` for local and online play. The Node server uses the same session and keeps authorization, storage, and the network stream in separate modules. [Game catalog](src/games/catalog.ts) · [Rules API](src/core/rules.ts) · [Move input](src/core/move.ts) · [Game tree](src/core/game-tree.ts) · [Match session](src/match/session.ts) · [Browser match interface](src/web/match-access.ts)

The [setup dialog](src/web/setup.ts) owns match settings such as clocks and human or AI seat assignments. Each game supplies a [synchronous function](src/web/setup/fields.ts) that updates dependent fields and returns a typed game configuration. For Cleg games the [board constructor](src/web/setup/cleg-constructor.ts) first captures the program or pending preset, its title and the board seed. It loads the board without changing controls. The dialog calls the function only if the edit is still current and the dialog is open. The preview and Start share one validated configuration, which the next edit invalidates immediately.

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

Local and online games share board validation. Graphs have no fixed maximum vertex, edge or face count. Grid construction checks dimension arithmetic before allocating storage. Go bounds the seat-by-stone placement table at one million entries before allocating default limits. Online Go applies additional limits on seats, stone colors and turn schedules.

Stored numeric identifiers use unsigned 64-bit values on both native Rust and WebAssembly. This includes graph vertices, action IDs, game position handles, Go groups and repetition keys. Datalog stores 64-bit terms. Array offsets, lengths and traversal cursors use the platform's native index type. Validate incoming IDs against the destination collection before converting them to offsets. A 64-bit ID does not imply that a browser can allocate a board of that size.

The [Rust ID type](src/engine/id.rs) and [TypeScript ID type](src/core/id.ts) encode IDs through `2^53 − 1` as JSON numbers and larger IDs as decimal strings. Dense board and game-tree arrays use numeric offsets after validation. Online match IDs use 16 hexadecimal digits. The [WebGL picker](src/web/board/picking.ts) carries two unsigned 32-bit words and a separate hit flag, so both zero and the largest ID remain selectable.

The [Rust Cleg compiler](src/core/cleg/mod.rs) implements the board language adapted from [Goes](https://github.com/PratherConid/Goes/blob/515d8d00ff6efa280737ee9cd841b2baeb34ecd7/shared/clegEval.ts) revision `515d8d00ff6efa280737ee9cd841b2baeb34ecd7`. It [parses and checks](src/core/cleg/syntax/) the entire program before [evaluation](src/core/cleg/eval.rs). The [built-ins](src/core/cleg/builtins.rs) compose [constructors](src/core/cleg/boards/), [modifiers](src/core/cleg/modifiers/) and [products](src/core/cleg/products.rs). Construction and Dots and Boxes face selection share [selectors](src/core/cleg/selectors/) that traverse sorted sparse adjacency. Each evaluation has its own work budget and seeded random stream. The order of vertices and faces matters for replay.

The [TypeScript adapter](src/core/cleg/index.ts) submits source and seed to a [board builder](src/engine/construction.rs) independent of live game sessions and returns the resolved graph or ordered face boundaries. When a program needs a font, the host reads the requested bundled file, passes the bytes directly to the builder and retries with the same seed. Rust [rasterizes the glyph outlines](src/core/cleg/fonts.rs) on both targets.

The [catalog](src/games/catalog.ts) accepts a [game request](src/games/definition.ts) that can omit defaults. Each Rust game validates the request and returns its [complete definition](src/engine/game.rs) with the initial position. Preview, play, records and training use this same definition. It is a valid request in its own right, so replay needs no new random choices. The client freezes the engine’s copy and the match reads it from the tree.

Chess, Amazons, Go, Quantum Go and Dots and Boxes share the [Board Constructor](src/web/setup/cleg-constructor.ts). Graph definitions save the resolved vertices and edges. The engine rebuilds adjacency on replay. Go also keeps the Cleg source and seed when supplied. Chess and Amazons save the concrete opening and either a graph or the tiled layout. A full snapshot must match the definition and supported record, rule and action versions before the [match](src/match/session.ts) can accept it.

A ruleset validates its board requirements at setup. Go and Quantum Go share liberty, capture, scoring and history code. Quantum Go tracks independent groups of occupied sites and queues resolution decisions when opponents touch. Keep reusable mechanics close to the games that share them, and extract a shared contract when their semantics agree. [Goes configuration and gameplay](https://github.com/PratherConid/Goes/blob/515d8d00ff6efa280737ee9cd841b2baeb34ecd7/Readme.md)

### Chess movement rules

[Chess presets](src/games/chess/setup.rs) choose the [geometry](src/games/chess/geometry.rs), [pawn double-step origins](src/games/chess/patterns.rs), [opening](src/games/chess/opening.rs) and [adjudication](src/games/chess/adjudication.rs). All boards use the same [default Datalog programs](public/chess_moves/). Rust embeds the files at build time for both native and WebAssembly targets. The [server](src/server/static.ts) also serves the sources as plain text under `/chess_moves/`. The [chess editor](src/games/chess/web/rule-editor.ts) displays the immutable sources from the engine's `defaultPrograms` metadata. Chess requests and records contain only the optional `baseDefinitions` extension and `customPieces` list alongside the opening and settings. Rust rejects attempts to replace built-in programs.

The [piece registry](src/games/chess/pieces.rs) assigns each custom type a code after the thirteen built-in kinds. Each entry has a unique case-insensitive name, a FEN symbol and a Datalog program. A name becomes a lowercase constant in `piece(A,K,S)`. The symbol works in FEN, labeled positions and algebraic notation. Chinese chess pieces and custom pieces carry their symbols for terminal rendering. WebGL uses SVG artwork for all thirteen built-in types and lettered disks for custom pieces. The engine validates each program during setup. It omits extra piece types absent from the opening when evaluating moves and attacks. Promotion and castling remain specific to pawns and kings.

The [Xiangqi opening](src/games/chess/opening/xiangqi.rs) uses the same [back-rank selection](src/games/chess/opening/ranks.rs) as Chess, with nine sites per side. Rust places the Generals and computes palace centers before the base program runs. It then uses the evaluated palace diagonals to place Advisors and completes both armies in matched pairs. The setup request uses `opening: "xiangqi"`. The game record stores the resolved FEN or labeled position and both palace centers, so replay needs no opening generator.

The [Chess presenter](src/games/chess/web/board.ts) offers Chess and Xiangqi surfaces on rectangular grids and Graph on every board. The opening never selects a style. Rust supplies the rectangle dimensions, river coordinate and evaluated [palace diagonals](src/games/chess/program/board.rs) once in setup metadata. The [Xiangqi surface](src/games/chess/web/xiangqi-board.ts) leaves the river open between ranks or shades a shared rank. The lines are decorative and each intersection retains its own picking area.

All Chess positions use the seat names White and Black. Each side's King or General determines which piece Rust protects. Chariots share the Rook program while keeping their own identity and artwork. Stalemate, draw counters and repetition follow the same Chess options for all openings.

The [default base definitions](public/chess_moves/base_definitions.dl) run once when the engine opens a game. The extension runs immediately afterward with the same work budget. It can read the default relations and introduce new ones. The compiler rejects redefinitions and references to position facts. The [chess adapter](src/games/chess/program.rs) retains its immutable facts for the entire tree. Directed steps distinguish a straight continuation from a turn even on a narrow cylinder. Each piece program compiles against those facts in its own namespace. A helper such as `slide` can have a different definition in each program. Queries populate position facts for the side being tested and evaluate only the relations needed for moves or attacks.

An arbitrary graph supplies `link(A,B)` in both directions for each edge. The base program derives `turn(A,B,C)` when distinct, nonadjacent endpoints A and C share B and another neighbor. A two-step path continues straight when it has no such turn and the continuation is unambiguous in both directions. Diagonals connect opposite corners and extend along matching quadrilaterals. A fork ends a sliding line. Arbitrary graphs have no double-step origins or castling routes.

For every board, Rust compares only adjacent vertices in the embedding used by the rules, before any camera or projection transform. `higher(A,B)` means B has a strictly larger second coordinate than A. `sameFile(A,B)` and `sameRank(A,B)` test equality of the first and second coordinates respectively. A missing second coordinate counts as zero. Further coordinates do not affect these comparisons. `homeHalf(A,S)` splits the embedding at the midpoint of the minimum and maximum rank. White gets the lower half, Black gets the upper half, and both include the midpoint. The elephant program applies this relation to the origin, intermediate cell and destination. A Soldier can step sideways only from a vertex outside its own half.

Rust supplies `palaceCenter(A,S)` from each General’s nominal home site or from explicit vertex labels in `palaceCenters`. A home site is the middle of the nine selected back-rank vertices, even for a custom position where the General has moved. Rust chooses the adjacent vertex with the largest positive rank gain for that side. Ties favor the same file, then lower vertex indices for White and higher indices for Black. A shared center is possible on a short board. The base program adds neighbors on the same side of the river and marks diagonal steps through the center. Opening validation and the piece programs use the same relations. The General's attack query traces an unobstructed file to the opposing General using `piece`, which remains visible when the opposing General cannot be captured.

The base program defines `ahead` for each side and `fileStep` for edges ahead on the same file. On tiled boards `forward` uses only `fileStep`. Arbitrary graphs supply `link`, so every edge ahead is also a possible advance, including slanted edges. The attack relation includes slanted edges ahead and same-rank steps from the end of a `fileStep`. Keeping this second rule tied to `fileStep` prevents a slanted advance from creating extra two-edge attacks. The [pawn program](public/chess_moves/pawn.dl) checks occupancy, double advances, en passant and promotion. A pawn promotes on arrival where `hasForward` is false, independent of occupancy. The sealed-pawn draw test reads the default `forward` and `pawnDiagonal` relations. Rust tracks the crossed rank for en passant on tiled boards.

The [Datalog evaluator](src/core/datalog/) supports finite relations, set semantics, positive recursion, `different` and stratified `not` over both inputs and derived relations. A rule must bind every variable in a positive relation. Rules cannot redefine an input or depend on their own negation. Each program is limited to 8,192 bytes and 64 clauses. Relations take 1 to 8 arguments. Each clause may use 32 variables and 16 conditions. Base definitions and each position have separate work limits for joins and row generation. The position limit includes all king-safety queries. [Both limits](src/games/chess/mod.rs) scale in blocks of 512 vertices. The runtime returns setup or transition errors before appending a position.

| Program | Interface |
| --- | --- |
| Base definition inputs | `cell(A)`, `link(A,B)`, `step(A,D,B)`, `axis(D)`, `diagonalDir(D)`, `bend(D,E)`, `higher(A,B)`, `sameFile(A,B)`, `sameRank(A,B)`, `home(A,S)`, `homeHalf(A,S)`, `palaceCenter(A,S)`, `promotion(P)`, `castle(C,S,A,T,R)` |
| Default base relations | `straight(A,B,C)`, `turn(A,B,C)`, `jump(A,T)`, `adjacent(A,B)`, `diagonal(A,B)`, `diagStraight(A,B,C)`, `neighbor(A,B)`, `next(A,B,C)`, `edge(A,D,B)`, `ahead(A,S,T)`, `fileStep(A,S,T)`, `forward(A,S,T)`, `pawnDiagonal(A,S,T)`, `hasForward(A,S)`, `crossedRiver(A,S)`, `palace(A,S)`, `palaceDiagonal(A,S,T)` |
| Additional piece inputs | `source(A)` selects this kind of piece for `side(S)`. `piece(A,K,S)` includes both sides. `empty(T)`, `occupied(T)`, `friendly(T)`, `enemy(T)` and `available(T)` test occupancy. Enemy means capturable, and available means empty or capturable. Special moves use `enPassant(T)`, `right(C)`, `rookAt(R)` and `clearRoute(C)`. |
| Required piece outputs | `attacks(A,T)` covers defended squares, including those defended by pinned pieces. `pseudoLegalMove(A,T)` proposes ordinary moves. |
| Optional special outputs | The pawn can emit `promote(A,T,P)` and the king can emit `castleMove(C)`. A castling route associates side S, king origin A, king destination T and rook origin R. |

The [Rust move engine](src/games/chess/movement.rs) validates the moving piece and updates pieces, castling rights, en passant and counters. Repetition uses the en passant target only when a legal capture exists.

With `checkAttackOnKing` enabled (the default), Rust protects each side's King or General from capture, tests its safety after each candidate and checks castling transit squares. With it disabled, Rust skips king-safety queries at setup and during play. The opposing King or General becomes a valid target in both `enemy` and `available`. Capturing it ends the game with a `king-capture` win before the engine generates replies. Turning off king safety, using custom rules or starting with any Chinese chess pieces disables orthodox material and forced-line draw inference.

The [Chess setup panel](src/games/chess/web/setup.ts) passes the compiled Cleg graph to the [board classifier](src/games/chess/board.ts). It checks the entire numbered edge set against candidate rectangular, cylindrical and hexagonal tilings. Matching boards use chess coordinates and tile layouts. Other boards keep the supplied vertex order, labels, edges and embedding in the [Chess configuration](src/games/chess/rules.ts). On an 8×8 rectangle, ordinary chess and Chess960 support algebraic notation. PGN export requires orthodox pieces, default movement rules and king safety enabled.

The [Chess opening](src/games/chess/opening/ordinary.rs) uses the same algorithm on every board. Sort vertices once in ascending `(x1, x0, x2, …)` order, keeping vertex order for identical coordinates. Take the lowest eight for White and the highest eight for Black, including all vertices tied on `x1` at each cutoff. White takes the middle eight in `(x1, x0, x2, …)` order and places `R N B Q K B N R`. Black uses `(-x1, -x0, -x2, …)` and reverses the piece order to keep the queens and kings on their standard files. The engine reuses the ascending list for both sides. With `s` spare vertices, White starts at index `floor(s / 2)` and Black at `ceil(s / 2)`. Reject a start if the selected sets overlap. Only those sixteen pieces contribute to pawn placement. An empty vertex gets a pawn if it touches exactly one side. Pawn double-step origins remain a separate movement rule.

The browser keeps the random seed stable during preview. With **Randomized** enabled, Rust applies one permutation to both sets of eight non-pawn sites in ascending board order. Pawn sites stay fixed and the opening has no castling rights. When king safety is enabled, Rust tries up to 64 shuffles using the same compiled movement programs to avoid leaving Black in check. An invalid opening fails setup. The resolved record saves the actual FEN or [labeled position](src/games/chess/labeled.rs) so replay and online play start with the previewed pieces.

The [draw rules](src/games/chess/adjudication.rs) resolve `drawLimits.claim` and `drawLimits.automatic` independently, defaulting to 50 and 75 moves per player. Every branch keeps the FEN halfmove counter in plies. A capture or pawn move resets it. Boards JSON preserves both thresholds. For nondefault limits, PGN export adds a `BoardsDrawLimits` tag containing the claim and automatic counts in that order. Boards reads it before replaying any moves. Other PGN readers may ignore this extension.

### Amazons movement rules

[Chess and Amazons share the board classifier](src/games/chess/board.ts), [opening selector](src/web/setup/starting-position.ts), [predicate reference](src/web/setup/move-programs.ts) and [geometry relations](src/games/chess/program/board.rs). The [Amazons setup](src/games/amazons/setup.rs) loads just the Base Definitions and Queen programs. Both are editable in Amazons. [Openings](src/games/amazons/opening.rs) resolve to labeled cells on every layout. A cylinder joins the first and last files and uses the same opening coordinates as a rectangle.

The [Amazons movement adapter](src/games/amazons/movement.rs) evaluates the base definitions once. Each position queries `pseudoLegalMove(A,T)` with all friendly queens as sources. For each possible landing, it temporarily moves the queen, queries again with that queen as the sole source, then restores the cells. The two queries share one work budget across the whole turn. Both `empty(T)` and `available(T)` mean unoccupied. Arrows satisfy `occupied(T)` and `blocked(T)`. Only queens satisfy `piece(A,queen,S)`, `friendly(A)` or `enemy(A)`.

Rust enforces ownership and empty targets even for custom programs. It indexes legal shots by source and landing, omitting landings with no shot. The [game adapter](src/games/amazons/mod.rs) uses that index for valid selections, previews, uniform sampling of complete turns and detection of a trapped player. Only completed turns create tree nodes.

### Runtime flow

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

- **Keep all filesystem changes inside the Boards repository.** Boards code must never create, modify, or delete files or directories outside the repository root. This rule applies to the application, build scripts, tests, and training tools, including temporary files and cleanup. Paths supplied through arguments or environment variables must also stay within the repository for these operations. Node writers use [outputPath](src/project-paths.ts) before opening files or creating directories, including SQLite sidecars. The build checks existing output directories before invoking tools that choose their own filenames. The [Rust trainer](src/ai/runner/training/files.rs) resolves output parents before staging artifacts. [Python workers](training/runtime.py) check their destinations and keep framework caches here. Read-only inputs and in-memory databases need no output path.
- **Give each game one directory.** Under `src/games/<game>/`, keep portable rules, configuration, and record formats alongside the adapters that game supplies. Go's directory includes browser setup and presentation in `web/`, online limits in `server/`, and command-line setup and import in `terminal/`. [Go](src/games/go/) · [Record format contract](src/games/record-format.ts)
- **Keep dependencies directed toward shared contracts.** Rules depend on the portable core. Adapters depend on game rules and the contracts of their own host. Each host's registry selects its adapters. Shared rendering, HTTP, and terminal utilities live with the hosts that own them. [Browser setup registry](src/web/setup-registry.ts) · [Online validation registry](src/server/online-games.ts) · [Terminal registry](src/terminal/games.ts)
- **Give state one owner.** Use typed values and explicit operations across module boundaries. Validate external inputs at their entry points. When changing an interface across layers, update its owner and callers together and test the handoff. [Pre-production policy](Readme.md#boards)
- **Give each decision one authoritative source.** A registry can use an ID to select a game, presenter, evaluator or engine. Once a contract defines a capability, its owner must make the prerequisites explicit and provide one rule for deciding when it is available. Callers must use that rule. Inferring support from a name, ID or file path creates a competing rule. The server independently validates untrusted requests using the same contract as the UI.
- **Make architectural decisions deterministic.** Define each decision by explicit inputs and a single documented rule. The same inputs must produce the same answer. Never use guesses, samples or trial runs to decide identity, compatibility or availability. Confine randomness and heuristic evaluation to explicitly requested behavior such as board generation, AI play and training.
- **Keep files focused.** Group related types and functions around their public entry points. Split files when they accumulate unrelated responsibilities or become hard to navigate.
- **Share common behavior.** Reuse code when callers need the same behavior. A little duplication is fine when sharing would obscure the logic or couple unrelated modules.
- **Keep tests selective.** Favor a few strong assertions covering rule edge cases and [interactions between modules](#contract-checks).

## Build and hosting

The [Rust crate](src/engine/lib.rs) builds as a Node-API addon for the server and terminal, and as a WebAssembly module for browsers. The [host protocol](src/engine/runtime.rs) uses JSON requests and replies. Each engine instance holds the game definition and an append-only store of immutable positions. The [typed client](src/engine/transport.ts) pairs each operation with its request and reply types. It keeps each returned position handle and rollback checkpoint scoped to that instance. Only Rust interprets these identifiers. A failed replay or automatic continuation rolls the store and tree back together. Records contain events, so a new instance can reconstruct branches without sharing handles.

The browser, server, game tree, record adapters and match sessions use TypeScript. The online server stores accounts, sessions, and immutable game definitions in SQLite. It appends game-tree nodes in the same transaction as the live position and request receipt. After the initial snapshot, clients can receive new nodes and updated match information.

The [build script](scripts/build-engine.mjs) compiles the two Rust targets and runs wasm-bindgen before TypeScript compilation. The browser bundle uses esbuild and loads `/build/boards_bg.wasm` before opening a game. The server serves the static assets with compression and cache validation. [esbuild](https://esbuild.github.io/)

## Board presentation

Rules expose the graph, the viewer's position, and the available actions. In the browser, setup previews and live play select a board presenter from the same registry. The presenter prepares the static geometry and any glyphs for that board. For each position, it uses the visible pieces, available vertices, draft, and focus to produce a world-space scene. Rendered objects can carry a vertex ID for picking, and the presenter can supply game-specific accessibility descriptions. [Rules API](src/core/rules.ts) · [Presenter registry](src/web/board-presenters.ts) · [Scene and presenter contracts](src/web/board/scene.ts)

Each game keeps its presentation in `src/games/<game>/web/board.ts`. Go owns stone geometry and hoshi, Chess derives its prism silhouettes and top artwork from the same piece images, and Othello owns disc flips. Presenters compose shared functions in `src/web/board/` for graph edges, square and hex tiles, piece meshes, and vertex highlights. Amazons reuses the Chess queens and the [shared prism renderer](src/web/board/pieces.ts) and supplies its own X-shaped mesh for blocked squares. Hexagonal Amazons uses the same tile helper as Hex. [Go presenter](src/games/go/web/board.ts) · [Chess artwork and attribution](src/games/chess/web/artwork/LICENSE.md) · [Othello presenter](src/games/othello/web/board.ts) · [Shared surfaces](src/web/board/surfaces.ts)

Each presenter chooses how to highlight keyboard focus, selections, and marked vertices. Tiled Chess, Amazons, Checkers and Othello recolor selected tiles. The Xiangqi surface uses rings for selections and captures. [Chess and Amazons](src/games/chess/web/piece-board.ts) use the Go edge and selection helpers on arbitrary graphs, with camera-facing pieces, blocked cells and legal move dots. In Amazons and Checkers, the highlight follows the moving piece during a multi-step turn.

Go and Quantum Go always draw camera-facing selection and focus rings at the vertex's depth. Rings around unresolved Quantum Go stones share the depth of their disks. Other presenters can specify a billboard depth or use the shared default, which aligns rings with the board on planar layouts and faces them toward the camera on spatial layouts. [Highlight geometry](src/web/board/highlights.ts) · [Shared vertex rendering](src/web/board/vertex-scene.ts)

The shared board layer in `src/web/board/` owns camera and input handling, accessibility controls, WebGL drawing, and depth-based picking. It receives the selected presenter from the browser and draws the scene it prepares. A click or tap returns a vertex ID to the existing move-input flow. The surface schedules animation frames, and each presenter defines its own transitions. [Board surface](src/web/board/surface.ts) · [WebGL renderer](src/web/board/webgl.ts)

Camera movement updates a shared CSS transform for the [accessibility controls](src/web/board/accessibility.ts) using the same matrix as WebGL. Buttons keep their board-space coordinates until their anchors move. Arrow keys project the anchors on demand to determine the next vertex in screen space.

The [WebGL instance layers](src/web/board/instance-layer.ts) group objects by mesh and visibility for drawing and picking. A prepared board keeps its vertex arrays and instance buffers across frames, including when a highlight temporarily disappears. Each update draws active batches in first-use order and uploads their current instances into reusable storage. A larger batch grows its storage, and replacing the prepared board releases the old batches.

A presenter can set `billboardDepth` in board units to face an instance toward the camera. The [vertex shader](src/web/board/shaders.ts) projects the anchor and size at the vertex and tests depth at the specified distance toward the camera. Drawing and picking use this same projection. The [Quantum Go presenter](src/games/quantum-go/web/board.ts) uses it for the disks, numbers and rings of unresolved stones. Orbiting updates the camera matrix without rebuilding the instances.

For circles and rings, fully covered pixels write depth in the opaque pass. The renderer blends partially covered pixels against that completed image with depth testing on and depth writes off. This keeps the board color out of the seam between overlapping stones. Picking covers the whole shape in one pass.

Presenters declare display choices and how each option affects the scene. The first option is the default for new games and previews. The [viewport](src/web/board/camera.ts) keeps selections per match in the tab, alongside the camera and projection matrix. A game can select its preparation function from the setup and display preferences. The surface rebuilds static geometry when the function or active projection changes, preserving the camera, keyboard controls and move draft. Frame-only preferences reuse the prepared geometry. Go, Gomoku, and Quantum Go share the [stone display options and renderer](src/games/go/web/theme.ts). Quantum Go draws unresolved groups separately to keep their numbers visible.

Go and Quantum Go derive territory from the [same empty regions used for scoring](src/games/go/regions.rs). During resolution, [Quantum Go](src/games/quantum-go/view.rs) uses the stones visible in the pending turn. The [shared presenter helper](src/games/go/web/ownership.ts) can draw the resulting ownership map without running AI analysis.

Presenters also declare whether their geometry supports an editable projection. Layout validates all three rows against the graph's embedding dimension before using the matrix for geometry and picking. [Presenter contract](src/web/board/scene.ts) · [Projection editor](src/web/board/projection-editor.ts) · [Board layout](src/web/board/layout.ts)

## Design rationale

- **Rules stay portable.** Goes maintains game rules in TypeScript and C++. Boards uses one rules implementation behind the game API so legality, chance, and replay agree across clients and bots. Each runtime can optimize branching behind the same position contract. [Goes' C++ and TypeScript differences](https://github.com/PratherConid/Goes/blob/515d8d00ff6efa280737ee9cd841b2baeb34ecd7/ai/Readme.md#differences-from-the-typescript-engine)
- **Configuration follows ownership.** Goes' `GameConfig` groups the board program, Go rules, and player slots. Boards gives board construction, ruleset configuration, and seat assignment independent schemas. A match references the first two through its game definition and manages its own occupants. This lets a ruleset or host evolve without editing every game's configuration model. [Goes game configuration](https://github.com/PratherConid/Goes/blob/515d8d00ff6efa280737ee9cd841b2baeb34ecd7/shared/gameConfig.ts)
- **The application owns connections.** Goes creates its server connection in the renderer module. In Boards, the application wires a local or network match client into the UI. The same board screen can render a live match, an offline game, or a replay from its view contract. [Goes renderer](https://github.com/PratherConid/Goes/blob/515d8d00ff6efa280737ee9cd841b2baeb34ecd7/src/renderer.ts)
- **Worker placement is a deployment decision.** Goes starts a process per AI-assisted match, and its inference requests carry move history for state reconstruction. Boards' agent API is scoped to an authorized search root and revision. A host can update a resident worker or reconstruct a root from a snapshot when needed. Choose in-process execution, a worker pool, or process isolation based on throughput and failure isolation. Evaluator batching can span independent searches that use compatible models. [Goes hosting](https://github.com/PratherConid/Goes/blob/515d8d00ff6efa280737ee9cd841b2baeb34ecd7/Readme.md) · [Goes inference server](https://github.com/PratherConid/Goes/blob/515d8d00ff6efa280737ee9cd841b2baeb34ecd7/ai/Readme.md#inference-server)

Preserve behaviors such as turn-list-sensitive superko and permanent resignation in the Goes-compatible rules profile. Each ruleset owns its own turn schedule, visibility, and rewind semantics.

## Game and move input APIs

The [rules](src/engine/game.rs) report exactly one status for each position. The [tree](src/core/game-tree.ts), [search](src/ai/tree.rs) and [self-play](src/ai/runner/play.rs) use that status to decide what can happen next.

| Status | Supplied by the rules | Host action |
| --- | --- | --- |
| Decision | Acting seat | Request a player move. |
| Forced | Acting seat and complete choice | Apply its move with the automatic flag. |
| Chance | Outcomes with IDs and weights | Sample one outcome or replay the recorded ID. |
| Terminal | Result with kind, winners, reason and optional margin | Stop advancing this position. |

Rust defines the [position status and result](src/engine/status.rs), [pieces and board](src/engine/view.rs) and [available actions](src/engine/moves.rs). Games return typed values. The [runtime](src/engine/runtime.rs) serializes them for both native and WebAssembly hosts. The `Termination` enum also supplies the list of result kinds accepted by the record reader. Winners identify a sole winner, tied leaders, or a draw when empty. Scoring and export use the result kind and numeric fields independently of display text.

The [game view registry](src/games/views.rs) defines the game IDs and the type of each game's optional `details` object. Keep shared fields on `BoardView` and define game-specific details in the game module. For example, after checking `view.game === "go"`, a presenter can read `view.details.playable`. [Setup information](src/engine/info.rs) travels once at initialization. Extra setup data such as Chess piece symbols lives under `metadata`. Neither extension can overwrite shared fields.

The [host interface](src/core/rules.ts) reads status, ply and resigned seats from each immutable position. `GameTree.summary` supplies the corresponding `PositionSummary` without rendering the board. On first use, `GameTree.view` combines that summary with the requested `BoardView` and caches the resulting `PositionView`. The web presenter receives [BoardFrameInput](src/web/board/scene.ts), which adds transient selections, focus and overlays for a single frame.

After editing the Rust contract, run `npm run generate:views` and include the [generated TypeScript](src/core/views.generated.ts) in the same change. The [generator](src/engine/view_types.rs) uses `ts-rs` to follow the Rust types and their Serde field names. [The TypeScript printer](scripts/view-types.mjs) makes the host declarations read-only. `npm test` checks that the committed file still matches the contract. The generator runs only during development.

Keep game-wide setup on the game. The [Game panel](src/web/game-summary.ts) prepares the board description and settings once when a game becomes active. Navigating the tree updates the position fields in place and preserves expanded sections. The [Go panel](src/games/go/web/status.ts) reads the Cleg source, schedule, scoring seats and placement limits from the resolved game definition. The viewed position supplies legal colors, cumulative placements and captures. Rust [measures stones and territory](src/games/go/regions.rs) by color before applying the scoring rule and seat assignments. Reviewing a variation uses that node’s counters even when play continues on another line.

- **Selections.** Bind [MoveInput](src/core/move.ts) to one position. [Rust](src/engine/moves.rs) supplies the legal vertices and options, the fixed Finish action ID and its meaning at this prefix. `finishKind` is `"move"`, `"pass"` or `null` when Finish is unavailable. `decode(actions)` checks a completed sequence. `validate(move)` checks a structured move. Both produce a choice with a canonical move, label and selections. Drafts belong to the acting player and match revision.
- **Rule events.** [RuleEvent.apply](src/engine/event.rs) validates one move, chance outcome, resignation, timeout or agreed draw against its parent. The game supplies the new position and transition label. Loading, training openings and self-play verification use this operation too. The host authenticates players and controls clocks, rewind voting and randomness. The rules determine a command’s game effect.
- **Branches.** Positions include the history required for future transitions, such as superko or castling rights. Rejected events leave the parent intact. A failed Quantum Go attempt that counts as a pass is a valid transition. The tree owns parent links and imported result annotations. An imported result can supersede a final score without changing the underlying rules position.

## Game tree and replay

Store each game as a rooted tree. The root holds the initial game definition. Each child has a stable node ID, one parent, and the decision or rule transition that reached it, including any resolved chance outcome. A node can have multiple children. For example, the chess position after `1. e4` can have children for both `1…e5` and `1…c5`. Further decisions extend either child independently.

- **Read and replay.** Each live node refers to a stored Rust position. Loading a record rebuilds the positions by playing each event from its recorded parent. `describe(nodeId).children` lists available continuations. Two nodes with the same board layout can have different superko history, repetition counts, or castling rights.
- **Create a variation.** Repeating a move reuses its canonical move node. The [game tree](src/core/game-tree.ts) follows matching forced moves and samples each chance event afresh using the rules’ full outcome distribution. At each draw it follows the child with the sampled outcome ID or adds that child if missing. This shares the common prefix of multi-step resolutions. Loading a record applies the saved outcomes directly. If an imported record has several matching children, play follows the first in tree order.
- **Play a live line.** A match points at one live node in the tree. A successful submission advances that pointer along an existing or new continuation. Reviewing or exploring a variation leaves the live pointer alone. Multiple live matches can continue from different nodes with their own seats, clocks, and revisions.

A path through a saved game tree is a line. The AI can analyze any permitted node using its position and history. Search can create temporary branches or share equivalent positions internally. Saving a variation is an explicit game-record operation.

### Generalized Go positions

Each position holds a [`GoAlgoState`](src/games/go/algo.rs) with occupancy, group membership, distinct empty liberties and the neighboring stones of other colors. The game supplies one immutable graph. Placing a stone merges adjacent groups of its color. A capture selects all eligible groups before releasing any liberties. Unchanged groups are shared across positions. The [rules layer](src/games/go/movement.rs) applies each turn's friendly and protected colors, placement limits and suicide policy.

Each Go position keeps its legal placements and pass availability, including after play continues down a branch. A placement stores its site, color, whether it self-captures and whether it revisits a position on this branch. Move generation examines neighboring groups and uses temporary occupancy for repetition checks. It builds a successor only when the move is played.

The [history manager](src/games/go/history.rs) answers two different questions about the same branch.

- **Has this position occurred?** The [game index](src/games/go/history/index.rs) assigns IDs to exact occupancies. Situational superko includes the next turn-list slot in the key, even when two slots name the same player. Ordered maps compare the full contents without hashing. Candidate lookups never insert keys. Each position holds a [persistent set](src/games/go/id_set.rs) of IDs seen on its path. Superko forbids a placement that repeats one of them. Simple ko forbids only a return to the preceding board and marks other repeats as legal revisits.
- **Which board was on the path at each ply?** Each ply references the indexed occupancy. Every completed placement or pass links back to the preceding ply. A pass can repeat an ID and still advances this path. Variations share their unchanged ancestors. `History::boards()` walks the path newest first, so reading the last N plies takes N steps without copying boards or keeping earlier legal lists alive. The rules need no model settings.

Boards checks ko and superko against the final occupancy after all captures and any self-capture. This includes groups that already lacked liberties at turn start. An opposing capture can restore a liberty and save such a group. Goes checks for repetition earlier, before resolving those groups. Passes bypass the check and record the resulting position. A failed replay discards keys introduced by the rolled-back positions. Repetition IDs are internal to the Rust instance and are rebuilt on replay.

[Liberties and pressure](src/games/go/ai/liberties.rs) estimates each chain's security and uses the same seat ownership, komi and prisoner accounting as the scorer. Its [move priorities](src/games/go/ai/liberties/policy.rs) count distinct liberties after joins and captures and discourage filling likely eyes. Under simple ko, a placement that returns to a previous board reduces the priority of another immediate revisit. Passes skip this preference. These estimates guide MCTS while the rules retain control of legality and terminal scoring.

### Quantum Go positions

The Quantum Go rules in Boards are vaguely based on [André Ranchin’s *Quantum Go*](https://arxiv.org/abs/1603.04751). Each [position](src/games/quantum-go/mod.rs) stores a single Go board and the unresolved groups in placement order. An entangled group identifies the sites of one placement. It is independent of the connected strings that Go uses to compute liberties. Every site is occupied until removed.

The `groupSizes` setting is a nonempty set of positive integers, stored in ascending order and defaulting to `[1, 2, 3]`. During placement, [move input](src/games/quantum-go/input.rs) offers Finish at an allowed size and further selections only when a larger size fits. A single-site placement uses `sites: [A]`. An owner’s choice uses `keep: A`. The pending turn distinguishes the two decisions even though both use one selection.

With `touchAutocollapse` enabled (the default), input divides empty sites into two sets using the settled board and the same contact rule used for resolution. A touching site is a complete, single-site placement even if size 1 is disabled. The client submits it immediately. Only the remaining sites can participate in larger groups. A multi-site move containing a touching site is invalid in any order, so sorting sites for the record remains valid. With autocollapse off, all empty sites use the configured group sizes.

Self-play gives each immediate single-site move weight one. For the other sites it weights each feasible size by the number of distinct combinations of that size, then samples without replacement. After a failed placement under the `retry` rule, a voluntary pass also has weight one so self-play can escape positions where every placement fails.

A pending [turn](src/games/quantum-go/turn.rs) holds working occupancy and a queue of groups that may need to resolve. Contact requires a board edge between different placements. The `resolveSameColor` setting defaults to true. Disabling it excludes friendly stones and groups. A single stone can trigger contact but never enters the queue itself.

The `resolutionOrder` setting determines which seat starts the cycle. With `opponents-first` (default), the following seat starts and the new group goes last. With `mover-first`, the new group leads, followed by the mover’s older groups and then the remaining seats. Each seat’s affected older groups enter the queue in placement order. Removing stones can break contact but cannot create new adjacencies. The engine rechecks contact before every choice, excluding neighbors within the group itself.

Each choice keeps one stone. Owners submit a `keep` decision, or the engine offers equally weighted `keep:<site>` outcomes for the current group. A resigned seat’s groups resolve randomly. Replay uses the recorded choices. The engine never enumerates combinations of outcomes.

After opposing captures, the engine checks suicide and situational superko against occupancy and the next seat. On failure, `restore` undoes the attempt and counts a pass. The `keep` policy also counts a pass but retains the resolutions of earlier groups. The `retry` policy restores the original board, entangled groups, captures, pass count and Go history. The original placer acts again, even when a different player made the last resolution choice. The game tree records the attempt and its outcomes for replay. With retries enabled, the displayed ply advances only when a placement succeeds or a player passes.

Each completed turn advances the regular turn order and records one Go history entry. After settlement, the engine removes captured sites from each entangled group, including stones captured through a connected string. A lone survivor becomes an ordinary stone. A full round of passes triggers Go area scoring on the occupied board, including every unresolved site.

## Match and client API

- **Define an operation once.** The [shared protocol](src/match/operations.ts) pairs each method and path with its sign-in requirement, body and query readers, success status and reply type. The [router](src/server/api-router.ts) matches paths and validates incoming fields. Every entry needs a [handler](src/server/api.ts) with the declared result. The [browser](src/web/online-client.ts) supplies the operation name and typed parameters. Its reply type follows from the operation.
- **Assign seats.** [Setup](src/server/seating.ts) resolves every invitation before publishing a room. Joining claims one open seat. Accepting or declining acts on all seats reserved for the account at the supplied revision. Hosts can take several seats. The [room](src/server/room.ts) applies the optional shuffle and starts the clock once, when the last seat fills or a full room is created. Restoring the room preserves both.
- **Authorize actions.** [RoomAccess](src/server/room-access.ts) uses account keys, seat assignments and current match state. Directory entries and the open board share `yourTurn` and `request`. Every [snapshot and patch](src/server/room-view.ts) also supplies the viewer’s [allowed actions and seat numbers](src/match/protocol.ts). The server recomputes permissions before acting. The browser uses names for display and applies local connection, review and busy-state checks. Resigning requires an explicit seat.
- **Submit.** The [command reader](src/match/mutation.ts) checks the shape of a structured move or action sequence. The [handler](src/server/match-mutation.ts) delegates to the room, which checks the human’s current turn. For an engine the room verifies the search root and settings. Both use [MatchSession.submit](src/match/session.ts) for the deadline check and game rules, including forced and chance events. Only a played move can count as an engine fallback.
- **Commit.** [MatchStore](src/server/match-store.ts) reads the persisted node count inside a SQLite write transaction. It saves new nodes, room state, the deadline and any request receipt together. It removes the mutable session from the cache before editing and caches it again only after commit. [Matches](src/server/matches.ts) then notifies observers. Competing moves against one revision cannot both apply.
- **Retry.** A command ID belongs to one account and match. Repeating the same revision and action returns the original node, if any, with the current viewer’s snapshot or patch. This leaves the sequence and timestamps unchanged and sends no second notification. Reusing the ID for different data is a conflict.
- **Subscribe.** Supply a viewer-specific snapshot followed by stream updates. A reconnect resumes from a valid cursor or takes a fresh snapshot. The stream cursor tracks delivery, including match events such as chat. The game revision identifies the state a decision targets. A commit can contain several rule transitions, such as a move followed by forced passes. Use stable history references for individual positions available to review. Countdown display updates leave the revision alone. A timeout or another authoritative change that invalidates a decision advances it.
- **Track games.** One event stream per tab carries personalized activity cards for hosted, played, invited, and followed games. The open online game also receives tree and chat updates on this stream. On reconnect the server sends the active list again. A separate archive query filters finished games by account and visibility before paging. Following changes only the follower’s subscription. [Directory](src/server/match-directory.ts) · [Streams](src/server/events.ts)
- **Chat.** Local matches own an in-memory log. The server appends numbered messages in SQLite, separately from the game tree. A fresh snapshot includes the latest 50 messages. Earlier pages use an inclusive message number and the same access check as the game. Stream updates carry the latest message number independently of the game revision. [Records](src/server/room-records.ts) · [Chat interface](src/web/match-access.ts)
- **Online rewind.** Only online matches expose rewind requests. The requester can name an earlier playable node or omit the target to find the parent of their latest voluntary move on the live branch. The room clears any draw offer and requests one vote from each other account with a non-resigned seat. It rewinds immediately if nobody else needs to vote. Otherwise it pauses the clock until approval, refusal or withdrawal. Each vote identifies the proposal so several accounts can respond concurrently. An accepted rewind records the target node, updates the live pointer, and creates a new match revision. Preserve the previous continuation as a variation. If restoration changes rule state, such as carrying over a permanent Goes resignation and applying forced passes, record those changes on a new branch from the target so the original node still replays faithfully.
- **Replay.** Store the initial game definition, submitted structured decisions, rule-visible controls, and resolved chance outcomes in a versioned record. A permitted attempt that becomes a pass still records the submitted decision. Record clock changes when they are part of the review record. Apply viewer permissions to replay, history, and live updates. The host retains private positions and authoritative events. Transport schemas and storage formats live at the adapter boundary.

A headless runner, in-process local host, and network host can use this contract. Human and AI decisions take the same validation path.

## User interface

Use a board-first workspace for local games, online play, spectating, and replay. Keep direct board controls, command entry, and docked or expanded panels. **Focused** mode hides the panels and secondary controls within the current browser window. The workspace restores the previous layout and keyboard focus on exit. Organize the panels by task so players can keep playing while opening history or chat, and give longer tasks such as editing a custom board the space they need. [Goes layout and controls](https://github.com/PratherConid/Goes/blob/515d8d00ff6efa280737ee9cd841b2baeb34ecd7/index.html) · [Goes panel navigation](https://github.com/PratherConid/Goes/blob/515d8d00ff6efa280737ee9cd841b2baeb34ecd7/src/sidePanel.ts) · [Goes responsive behavior](https://github.com/PratherConid/Goes/blob/515d8d00ff6efa280737ee9cd841b2baeb34ecd7/src/renderer.ts)

### UI design principles

Goes makes a task predictable when the code can answer three questions from state alone. **Which game and position am I looking at? What can I do here? What will still be here when I return?** Keep those answers explicit in Boards. These principles draw on [Goes’ client](https://github.com/PratherConid/Goes/blob/515d8d00ff6efa280737ee9cd841b2baeb34ecd7/src/renderer.ts) and [reproduced bugs in Goes](https://github.com/PratherConid/Goes/blob/master/Bugs.md).

1. **Give each decision one owner.** The match owns play and permissions. The directory owns membership and notices. The workspace owns navigation. A view displays their answers and reports intent. Hiding a button, rendering a tab or rebuilding a list must never change a game, accept or cancel a request, or navigate. Goes separates [board facts](https://github.com/PratherConid/Goes/blob/515d8d00ff6efa280737ee9cd841b2baeb34ecd7/shared/boardState.ts#L902) from [panel destinations](https://github.com/PratherConid/Goes/blob/515d8d00ff6efa280737ee9cd841b2baeb34ecd7/src/sidePanel.ts#L44).
2. **Separate the destination from its presentation.** In Goes, [Up follows the task hierarchy](https://github.com/PratherConid/Goes/blob/515d8d00ff6efa280737ee9cd841b2baeb34ecd7/src/sidePanel.ts#L166), [Back follows the path taken](https://github.com/PratherConid/Goes/blob/515d8d00ff6efa280737ee9cd841b2baeb34ecd7/src/renderer.ts#L1282), and [resizing changes the available modes](https://github.com/PratherConid/Goes/blob/515d8d00ff6efa280737ee9cd841b2baeb34ecd7/src/renderer.ts#L1113). In Boards the selected tab survives docking, overlays, expansion and Focused mode. Make the way out predictable. Close a temporary view only if it still belongs to the action that opened it. Return focus to a reachable control.
3. **Separate game status from the open board.** A match has one current status. An invitation is a request in a waiting match. A finished match leaves active games even if the player keeps reviewing it. [Goes moves a completed record once](https://github.com/PratherConid/Goes/blob/515d8d00ff6efa280737ee9cd841b2baeb34ecd7/src/renderer.ts#L905) and [looks up the selected ID across both collections](https://github.com/PratherConid/Goes/blob/515d8d00ff6efa280737ee9cd841b2baeb34ecd7/src/renderer.ts#L892). A background update must reach every affected summary without switching boards.
4. **Remember the player’s place.** Keep the live head, reviewed node and chosen continuation distinct. Follow new moves only while following live play. Keep review and camera settings with each game in this tab. Preserve a valid review across switches and refreshes. Cancel a partial move when its game or position changes. [Goes game state](https://github.com/PratherConid/Goes/blob/515d8d00ff6efa280737ee9cd841b2baeb34ecd7/src/renderer.ts#L764) · [Following a live move](https://github.com/PratherConid/Goes/blob/515d8d00ff6efa280737ee9cd841b2baeb34ecd7/src/renderer.ts#L4084)
5. **Share action rules across input methods.** Buttons, shortcuts, commands and gestures invoke the same operation and eligibility checks. Hide actions that never apply in the current context. Keep temporarily unavailable controls in place and disable them. Give text inputs and modal dialogs first claim on keyboard input. A cancelled or locked drag must never become a click. [Control state](https://github.com/PratherConid/Goes/blob/515d8d00ff6efa280737ee9cd841b2baeb34ecd7/src/renderer.ts#L1700) · [Pointer handling](https://github.com/PratherConid/Goes/blob/515d8d00ff6efa280737ee9cd841b2baeb34ecd7/src/renderer.ts#L3148)
6. **Protect work in progress.** Keep setup edits separate from the running game. Validate before committing and show errors where the player can correct them. Preserve drafts, caret and focus across unrelated events. Update only the log for a chat arrival and only the board for a camera drag. [Setup validation](https://github.com/PratherConid/Goes/blob/515d8d00ff6efa280737ee9cd841b2baeb34ecd7/src/renderer.ts#L2769) · [Chat updates](https://github.com/PratherConid/Goes/blob/515d8d00ff6efa280737ee9cd841b2baeb34ecd7/src/renderer.ts#L4130)
7. **Tie delayed work to its original context.** Identify the account, game, position or request that owns each result. Discard obsolete responses, including a cancelled request that finishes after a retry at the same position. Keep concurrent requests identifiable and independently actionable. [Analysis cancellation](https://github.com/PratherConid/Goes/blob/515d8d00ff6efa280737ee9cd841b2baeb34ecd7/src/renderer.ts#L703) · [Pending decisions](https://github.com/PratherConid/Goes/blob/515d8d00ff6efa280737ee9cd841b2baeb34ecd7/src/renderer.ts#L2742)

**Verify transitions as a player would.** Exercise complete tasks using visible controls with pointer, touch and keyboard input. Check the changed state and what must stay unchanged. Include resizing mid-task, switching games during review, a withdrawn invitation, an old response arriving late, and a background match ending while its list is visible. A programmatic click can succeed on a control that nobody can reach.

### Where UI decisions live

| Question | Owner | Contract |
| --- | --- | --- |
| What is open? | [Workspace](src/web/workspace.ts) | A tab, dock preferences, one temporary panel and Focused mode determine visibility and interaction. [Layout](src/web/layout.ts) applies that decision to the DOM, focus and keyboard navigation. |
| How do reference pages navigate? | [Reference dialog](src/web/reference.ts) | The [Cleg reference](src/web/cleg-reference/index.ts) supplies a tree of pages. Home and Up follow the tree. Back and Forward restore a visit and its scroll position. Both entry points open one dialog without changing the setup draft or browser history. |
| Which position should I see? | [GameViews](src/web/game-view.ts) | Keep a node, continuation, last known head and viewport per game in memory. Only the open view retains a match and computed line. [History](src/web/history.ts) pages that line without moving the board. |
| Which actions are available? | [MatchAccess](src/web/match-access.ts) and [play controls](src/web/play-controls.ts) | The match supplies permissions. [RemoteMatch](src/web/network.ts) checks connectivity. The playroom applies position and busy-state checks to all input paths. [PlayroomView](src/web/playroom-view.ts) presents the result. |
| What belongs in Games or Archive? | [DirectoryState](src/web/directory-state.ts) | Store one card per match. Pages supply membership and order. Live updates take precedence over older page reads. On reconnect, reconcile tracked games and refresh any visible archive pages. |
| Who can answer a request? | [RoomAccess](src/server/room-access.ts) | Compute the same viewer-specific [status](src/match/protocol.ts) for board and directory. [One prompt](src/web/match-request.ts) handles invitations, rewind votes and draw offers. Validate the waiting-room revision or proposal ID on the server. A draw offer has its own ID so it leaves the current move playable. |
| Which result is still relevant? | [Workspace](src/web/workspace.ts), [Lobby](src/web/lobby.ts) and the initiating task | Only the latest choice can open a board. An import that finishes after another choice goes into Games without switching boards. The lobby handles online sessions. Each form, AI search and pending answer owns its own attempt. Closing a form releases its controls. A late reply cannot close a new form. |

For a game ending in the background, the server publishes its new status. The directory drops the active card and updates Archive if visible. The selected board stays put. When the player reopens that record, the view restores a reviewed branch or follows the latest head if they left it live. The [state tests](test/ui-state.test.ts), [workspace scenario](test/browser/workspace.mjs) and [online records scenario](test/browser/records.mjs) exercise these boundaries.

### Control information duplication

Give each task one authoritative view where the player can see the full details and take the relevant actions. Repeat information elsewhere only when it helps the player make a decision or notice something that needs attention. Derive every summary from the same state as the authoritative view.

Make actionable summaries a direct route to the relevant item. Open the right panel or dialog, reveal the item and bring its actions into view, even on a phone. Use plain text for informational counts and make it clear where to find the details.

For example, **Online** in the Games sidebar lists invitations. Selecting one opens that match’s **Game** tab with the host, offered seats, **Accept** and **Decline** together. Answering it updates the list and the count after the username together. Keep match lists out of the account popup.

### Workspace layout

```text
Wide layout

┌────────────────────────────────────────────────────────────────────┐
│ Boards                          Games   Control  Focused   Account │
└────────────────────────────────────────────────────────────────────┘
┌─────────────────┬────────────────────────────┬─────────────────────┐
│ Games           │ Match · seats · turn       │ Control             │
│ New game        │                            │ History · Game      │
│ Local games     │           Board            │ AI · Chat           │
│ Online          │                            │ Selected tab        │
│ Import / Help   │ Move controls · View       │                     │
│                 │ Review navigation          │                     │
│                 │ Command input and feedback │                     │
└─────────────────┴────────────────────────────┴─────────────────────┘

Compact play view

┌─────────────────────────────────┐
│ Games   Control Focused Account │
│ Seats · turn · clocks           │
│                                 │
│             Board               │
│                                 │
│ Move controls   View   More     │
│ Review navigation       Live    │
│ Command input             Run   │
└─────────────────────────────────┘
```

| Region | Contents and behavior |
| --- | --- |
| Games sidebar | New Game, local games, **Online**, file import and command reference. New Game opens the ruleset and board presets, seat setup, and board preview. Under **Online**, **Games** lists waiting and playing matches with invitations first. **Archive** lists finished games you played, hosted or followed. Keeping a board open for review does not keep its match in **Games**. |
| Account | **Connect** or the username opens sign-in, account controls and the field for a match ID or server link. Show the number of games with updates as plain text after the username within the same button. |
| Main board | Seat names, side to move, clocks when enabled, and live or review status. Keep the board centered in the space available after the controls, command bar, and panels are laid out. Use a restrained panel palette, clear focus and selection states, and board visuals appropriate to each game. |
| Control panel | **Game** shows settings, seats, scores or counts, and match actions. **History** shows the current line and alternatives. **AI** shows analysis for the viewed node and local engine settings. **Chat** keeps its own log and composer. Dock, hide or expand the panel as a unit. Each tab scrolls its own contents, leaving the tab strip and close control available. |
| Main controls | Show **Finish** and **Pass** near the board when applicable. Keep **Cancel** visible in both layouts and enable it only while a draft can be cleared. Put **Reset**, **Lock board**, and **Reset and Lock** in the View group. Keep **Resign** accessible from the main area. Show **Rewind** only in online games. In local review, playing an alternative move creates a variation and **Live** returns to the current game. |
| Command bar | A labeled input with **Run**, Enter support, command history, completion, and a nearby result area. Show command help and examples without leaving the match. Route commands through the same actions and permission checks as buttons. Keep chat text separate. |

### Responsive behavior

**Parents allocate space before laying out their children.** The [play layout](public/styles/play-layout.css) sizes the header, controls and command area from the available dimensions and input capabilities. The board receives the remaining space. Within each region, use bounded tracks, local scrolling or a popover for overflow. Keep full names and scores accessible in **Control → Game** when compact labels are shortened.

A resize, rotation, panel toggle or change of mode can reallocate space. A changing score, clock tick, move option, continuation, validation message or command reply should leave neighboring regions in place. Check the board bounds before and after these changes on both touch and desktop layouts.

| Available space | Layout |
| --- | --- |
| Wide laptop or desktop window | Dock both sidebars. Hide either for more board space. Expand the **Control** panel for history, chat or analysis. |
| Split window or tablet | Dock the **Control** panel and open **Games** as an overlay. When the **Control** panel loses its dock, keep a focused field or pending request reachable. Otherwise remember the selected tab for reopening. |
| Narrow portrait screen | Give the board the main column. **Games** and **Control** open one overlay at a time. Use a bottom sheet for brief tasks and an expanded panel for history, setup, or long forms. Return to the same board and draft when the panel closes. |
| Short landscape screen | Favor board height. Use a side overlay, compact control rows, and scrollable panel content. Keep active move controls and the command launcher reachable without covering the board. |

Choose the layout from the space available to the board and panels, including short windows and zoomed layouts. Use container dimensions, with touch-specific behavior selected from input capabilities. Keep buttons large enough to tap, choose toolbar rows based on the available width, and send secondary controls to **More** before shrinking primary buttons. Preserve the selected match, viewed node, open tab, camera, and valid draft through resize or rotation. When typing on a phone, keep the input and its feedback above the on-screen keyboard and let the board reflow. Expanding a panel keeps a visible route back to the board. Restore keyboard focus to its opener on close.

For games with many seats, the board header shows the active player and seat count. The **Game** tab under **Control** shows the full roster with scores and clocks.

### Board input and branch review

- **Moves.** Use the same Select and Finish interaction for pointer, keyboard, and AI. Let ordinary placement take one click or tap when selection determines the complete move. Go offers a color picker only when several stones are legal at the selected vertex. Chess exposes promotion options, checkers previews successive jumps, and Quantum Go numbers each entangled group and highlights the group awaiting a choice. Othello animates committed flips and reports forced passes in history. Gomoku previews the next color and opening choices during Swap2. Use the ruleset's action view to show legal targets and control Finish.
- **Board navigation.** All games share a perspective camera. Square and hex boards have planar tile meshes, and graph boards use the configured vertex coordinates and edges. Pieces have fixed dimensions in board units. WebGL resolves visibility and pointer selection using depth. A tap selects a target. Drag, pinch, and pointer cancellation leave the move draft untouched. Each orbit drag follows Goes and rotates around the camera's current axes. The view controls and keyboard navigation are available for every game. [Goes camera rotation](https://github.com/PratherConid/Goes/blob/515d8d00ff6efa280737ee9cd841b2baeb34ecd7/src/camera.ts)
- **History and branches.** The History panel follows one path from the root to a leaf. It renders up to 25 rows at a time, starting at the leaf and working back toward the root. Each row shows the chosen position alongside its siblings in tree order. Every position on the path is highlighted, and the board's current position has a stronger outline. Paging changes only the visible rows. Selecting a position shows its ancestors and follows the first child at each fork below it. Step and jump controls follow the selected line and reveal the corresponding page. **Live** opens the live position. Where variations are allowed, playing from a reviewed position adds or follows a branch and preserves the live position.
- **Local random self-play.** The browser and terminal share [a self-play run](src/match/self-play.ts) that tracks the viewed node and whether play began live or on a variation. The [local match](src/web/match-access.ts) supplies seat assignments independently of AI pause and review state. All terminal seats are human. Runs started live use `MatchSession.submit`. Other runs use `MatchSession.variation` for every move, including AI replies, so reusing a continuation cannot change the live position, revision or clock.
  - On human turns the host supplies a fresh seed for each decision. Rust samples a complete move, accounting for different numbers of continuations per selection. Go samples legal site and stone combinations before considering a pass. Chess plays board moves and leaves optional draw claims to humans. The browser spends about 8 ms per animation frame on decisions, finishing any move already underway.
  - On AI turns the browser stops scheduling random moves. The [AI controller](src/web/ai-controller.ts) uses the assigned evaluator and checks that its reply still belongs to the current position. The run waits through a pause and resumes from the settled node after each AI reply. Only a human turn schedules another random batch. Recorded moves and chance outcomes suffice for replay.
- **State and authority.** The UI receives the viewer's board projection, draft, action mask, and match updates. Presentation adapters translate those views to glyphs, annotations, and layout. The client can query the local runtime or request a permitted action view from the host. Discard replies for older revisions or draft prefixes. Clear stale drafts on live position changes and keep review on its selected node. A command, button, or board click submits through the same match contract.

Check representative viewport sizes in CSS pixels, including 320×568 and 844×390 for phones, 768×1024 for a tablet, and 1366×768 for a laptop. Also test split-window widths and browser zoom. Include a dense 19×19 board, a spatial graph, a branching review, and a multi-step move. Exercise pane toggling, device rotation, resizing with a draft open, opening and dismissing the software keyboard, and playing with keyboard controls. Verify the board, essential controls, and command entry remain reachable at each size.

## AI APIs

The [Rust search engine](src/ai/search.rs) runs in native hosts and WebAssembly. It calls the [same rules](src/engine/game.rs) as interactive play. The TypeScript host supplies one branch and receives structured decisions or analysis. The [Rust trainer](src/ai/runner/training/mod.rs) runs experiments. It calls [Python](training/Readme.md) for neural inference, optimization and export. Browser, server and terminal play run the exported graph in ONNX Runtime.

### Agent and analysis

The [algorithm registry](src/ai/settings.ts) reports [capabilities](src/ai/capabilities.ts) for the current selection. The AI panel, command bar, terminal and server use the same checks for partial moves, live analysis and command overrides. A control's visibility or disabled state reflects those decisions. Each protocol defines which settings apply to an installation and the current options. For example, the [GTP settings](src/games/go/gtp/settings.ts) enable games per level only when the engine supports it and Monte Carlo is on. The server checks the request against its own catalog before replay and checks the verified position before launching an engine.

An AI seat selects a **host** (where the request runs) and an **algorithm** (how the move is chosen). The [player form](src/web/engine-fields.ts) owns these selectors. Each algorithm supplies its own editor. The [MCTS editor](src/web/mcts-fields.ts) manages evaluators, checkpoints, visits and temperature. The [external engine picker](src/web/external-fields.ts) manages installation and model selection. [Go](src/games/go/web/gtp-fields.ts) and [Chess](src/games/chess/web/uci-fields.ts) supply the controls specific to their protocols. The game and host determine algorithm availability. [Discovery](src/ai/options.ts) fills the options inside each algorithm and leaves parent choices alone. The [settings reader](src/ai/settings.ts) validates inputs for the executing host. The server applies its own limits to both seat assignments and review requests.

The [match layer](src/match/engine.ts) builds requests, budgets the clock and checks that the result still applies. The [agent](src/ai/agent.ts) dispatches by algorithm ID to an implementation registered on that host. The [native algorithms](src/ai/native.ts) share one private replay of the selected branch. [MCTS](src/ai/mcts.ts) binds an evaluator and runs the search and optional ONNX predictions. **Random** and Go’s **Random no-eye-fill** ask the game for a complete move and return it without a search.

To add a new move-selection algorithm, define its options in [AlgorithmOptions](src/ai/types.ts), register a settings reader and an editor if it needs controls, and supply an `Algorithm` implementation on the supporting host. The [protocol](src/ai/protocol.ts) separates a selected move from an optional position evaluation. The host submits the engine's choice unchanged after checking the turn and legality. A review can return estimates alone. Only a native MCTS policy lets the [decision code](src/ai/decision.ts) sample a move from a cached distribution. A model that supplies priors and values to MCTS belongs in the game's evaluator registry.

The [local controller](src/web/ai-controller.ts) reacts to position changes, navigation, player assignments and completed submissions. It owns pending searches, pause state and multi-move sequences. A navigation event suppresses automatic replies on recorded continuations while an unfinished variation can receive a reply. The [panel](src/web/ai-panel.ts) displays a snapshot and forwards commands. Rendering it repeatedly cannot launch or cancel a search.

- **Request.** [SearchRequest](src/ai/protocol.ts) identifies the match, revision, selected node, actor and exact draft prefix. It carries the resolved configuration, the ordered events on that branch, a seed and the selected algorithm’s validated settings. For a live timed move, the host also sets a deadline. It allocates one thirtieth of the remaining time plus 80% of the increment, capped at half the time left. Worker startup and replay consume that allowance. MCTS checks elapsed time between complete simulations. The authoritative match clock still decides timeouts. Today's games have public positions. A hidden-information game would need a different observation contract before using this worker.
- **Isolation.** Each [worker](src/ai/native.ts) has a private rules instance. Native search, samplers and external engines share its replayed line. On a branch change the client rolls back to the common prefix and applies the new suffix, including the recorded chance outcomes. A failed suffix leaves that prefix intact. External engines receive the verified events and position-bound input for checking their replies. Search cannot modify the live match.
- **Hosts.** A [browser worker](src/web/ai-worker.ts) serves one active local match or review. The [server queue](src/server/agents.ts) runs one turn at a time on a Node worker outside SQLite transactions. Queued work holds only a match ID. An online seat stores validated settings separately from account identity. A restart finds outstanding engine turns in persisted rooms. Server MCTS seats take at most 512 visits per turn. Each room needs a human slot. Local games allow entirely automatic play.
- **Commit.** Analysis never submits. The [worker client](src/ai/client.ts) discards late replies from cancelled workers. Before play, the host checks the root again and submits the structured move through the usual match methods. A server move additionally requires a live engine seat without a pending rewind. Clock expiration, legality, event storage and notifications follow the same path as human moves.

### External engines

**Resolve behavior from capabilities.** An installation ID identifies a particular executable and its resources. It has no effect on protocol behavior. Adding an engine that uses supported commands and calling conventions requires only an [installation manifest](Readme.md#installing-an-engine). Implement a new command once in the protocol that defines it. Add an [external algorithm](src/ai/external.ts) when a new protocol needs a different contract for settings, turns or results.

1. The [server](src/server/main.ts) performs passive [discovery](src/server/external-engines/discovery.ts) at startup. Each direct child of `external_engines/` can have an `engine.json`. The [program loader](src/server/external-engines/program.ts) validates the executable, arguments and optional resources. [Directory access](src/server/external-engines/directory.ts) checks every path component, skips links and indexes shared models by SHA-256. Discovery never runs the executable. A malformed installation produces a warning and leaves other installations available.
2. The manifest's `protocol` selects a registration function. [GTP registration](src/games/go/gtp/installation.ts) resolves a command list, parameters and [declared limits](src/games/go/gtp/limits.ts) into a [command plan](src/games/go/gtp/capabilities.ts). [UCI registration](src/games/chess/uci/installation.ts) resolves [options and measurements](src/games/chess/uci/capabilities.ts). Each protocol owns its capability schema.
3. The [registry](src/server/external-engines/registry.ts) publishes the public part of each installation through `GET /api/ai` under `engines[game][algorithm]`. Browsers receive installation IDs, names, resolved features, limits and optional model IDs and names. The server keeps commands, arguments, paths and process handles private. A seat stores an engine ID and only the supported settings. An absent model list means the engine needs no selection. An empty list means a required network is missing.
4. The [public protocol registry](src/ai/external-settings.ts) binds each algorithm to its game, position inspection, settings validation and display label. Setup, analysis and restored seats use the same checks. The [worker](src/server/ai-worker.ts) replays and validates the selected branch, then sends a normalized [Go](src/games/go/gtp/turn.ts) or [Chess](src/games/chess/uci/turn.ts) turn over a private [channel](src/server/engine-worker.ts). The installation rechecks the position and resources before leasing a process. The worker validates returned moves against the replayed game without adding tree nodes.

#### Go and GTP

The [compatibility check](src/games/go/gtp/compatibility.ts) validates the common Go requirements and [maps the graph](src/games/go/gtp/board.ts) to a rectangular grid using distances from two adjacent corners. It checks every edge independently of Cleg source, coordinates and labels.

The [GTP implementation](src/games/go/gtp/commands.ts) requires explicit declarations for protocol version, board size, reset, komi and replay. A fixed-rules installation plays only matching games. Optional [GTP extensions](https://github.com/lightvector/KataGo/blob/v1.19.0/docs/GTP_Extensions.md) handle non-square boards, setup stones, rule changes, budgets and analysis. When evaluation is requested, play prefers `kata-genmove_analyze` and review prefers `kata-search_analyze`. Either can return a move because each request replays its own branch. Plain `genmove` returns a move alone. The worker validates the choice independently of candidate ranking.

For live review, `kata-analyze` emits snapshots. Boards sends a blank line when the visit target or time allowance is reached and consumes the reply terminator before reuse. The [parser](src/games/go/gtp/analysis.ts) keeps declared measurements from the latest snapshot. Total visits come from `rootInfo` because symmetric candidates can repeat visits. Estimates use the acting player's perspective. The worker maps ownership from top-left row order to graph vertices and maps variations to board labels.

#### Chess and UCI

The [UCI position check](src/games/chess/uci/position.ts) shares the [ordinary chess rules and starting FEN](src/games/chess/rules.ts) with PGN export. Limits on initial material and FEN counters belong to the installation. The [move adapter](src/games/chess/uci/moves.ts) converts the actual branch to coordinate moves, including promotion suffixes and Chess960's king-to-rook castling. Replaying from the initial FEN preserves repetition history and the exact shuffle. Rust validates the returned selections, including the final action, under Boards' rules.

The [UCI adapter](src/games/chess/uci/protocol.ts) performs one `uci` handshake per process. It checks that the engine advertises the declared option types and covers the configured ranges. On every request it sets all declared options, including defaults, sends `ucinewgame` and waits for `readyok` after `isready`. It sends `position fen … moves …` and a bounded `go` command. A live clock can shorten the time limit. Browsers can select supported fields and numeric budgets only.

The [analysis parser](src/games/chess/uci/analysis.ts) combines incremental `info` messages by principal variation rank. It preserves centipawn and mate scores, bounds, search depth and total nodes when declared. Live review publishes snapshots of the same finite search. The final `bestmove` is the engine's choice even when it differs from every displayed variation. A cached evaluation never supplies that choice for a later turn.

#### Process ownership

The [launcher](src/server/external-engines/process.ts) passes arguments directly without a shell, restricts inherited environment variables and directs home, cache and temporary files into the installation. Only administrators can install programs. They must trust the executable, arguments and configuration. Boards provides no OS-level sandbox.

Some capabilities control startup. The [GTP installation](src/games/go/gtp/installation.ts) translates validated [GNU Go settings](Readme.md#using-gnu-go) into a fixed set of flags. The `gnuGo` prefix identifies this calling convention. Any installation can declare support. The same arguments form part of the process reuse key, so changing the level, Monte Carlo mode or its budget starts a new process. A setting sent on each replay, such as a visit limit, can change on a warm process.

The [process pool](src/server/external-engines/pool.ts) serializes complete turns across live and review workers. It keeps one process warm for the same installation, model and launch options for up to two idle minutes. A cancelled or expired waiter leaves the active process alone. Cancelling an active turn, a failed command, switching resources or shutting down the server retires the process. The two-minute hard deadline includes queueing, startup and replay. A shorter live clock allowance takes precedence with a brief transport margin. Local requests report a failure. The [online queue](src/server/agents.ts) can retry once with the game's built-in search under the same deadline. The commit checks the original assignment and root and records the settings actually used.

### Model discovery and the UI

[Goes](https://github.com/PratherConid/Goes/blob/515d8d00ff6efa280737ee9cd841b2baeb34ecd7/src/renderer.ts#L696) sends local engine moves and analysis through a WebSocket to the server, which [manages a C++ process](https://github.com/PratherConid/Goes/blob/515d8d00ff6efa280737ee9cd841b2baeb34ecd7/server/src/engineManager.ts) per active game. The engine [matches game configurations](https://github.com/PratherConid/Goes/blob/515d8d00ff6efa280737ee9cd841b2baeb34ecd7/ai/Readme.md#checkpoint-directories-and-matching) to checkpoint directories. Its renderer schedules analysis for the displayed ply when territory or visit overlays are enabled. A result can also drive the next move.

Boards separates model availability from seat assignment. The [import dialog](src/web/ai-resources.ts) adds files to one [in-memory library per tab](src/web/browser-models.ts). The browser and server each use the same [model index](src/ai/model-library.ts) to group files by their embedded game ID and skip duplicate content. Setup and analysis filter the library of the selected host for the current rules and board. Local matches keep seat settings and checkpoint IDs. Browser model bytes stay in the tab and can also serve local review of online matches.

The [AI panel](src/web/ai-panel.ts) schedules local AI turns at the live node and on the viewed variation. Navigating to an internal node holds the recorded reply for review. Playing into the same variation or visiting its unfinished leaf allows an automatic reply. Variation moves go through `MatchSession.variation` and use no live clock budget. Manual play and analysis have separate settings from the assigned seats. The [inference client](src/web/inference.ts) dispatches to the local WebAssembly worker or the server. A local seat can use either host. Online AI seats stay under server control.

[Node hosts](src/ai/node-models.ts) scan `models/` recursively at startup for regular `.onnx` files. A shared [Rust reader](src/ai/onnx.rs) checks metadata, dynamic input and output shapes and tensor types, then hashes the complete file with SHA-256. The server builds one read-only map from the embedded game ID to its list of distinct checkpoints. Online matches and analysis share that map. File names are display aliases and identical copies share one entry.

The [ONNX reader](src/ai/onnx.rs) asks the [declared game](src/games/model.rs) to validate its `gameConfigMatcher`. The public `ModelTarget` carries that predicate, game ID, rules revision and encoder ID. [TypeScript](src/ai/evaluators.ts) batches the targets for a neural evaluator through `matchModels` and keeps the files accepted by Rust. The [encoder](src/ai/encoder.rs) checks the same identity and predicate when loading the selected network. Training checks each source and replay checks each imported game. [Othello](src/games/othello/matcher.rs) matches rectangle width and height independently.

[Go](src/games/go/matcher.rs) keeps the parsed board identity from [Goes’ weak equality](https://github.com/PratherConid/Goes/blob/c817ad98337f2106453feeec7073a69d37fb6736/ai/src/game/game_config.cpp#L11-L60). The model declares the allowed values for each rule in its [matcher](training/Readme.md#game-configuration-matchers).

- Use the [parsed Cleg program](src/core/cleg/syntax/print.rs) without executing it. Whitespace, comments, redundant parentheses and equivalent numeric literals disappear. `rectB(3*3,9);` and `rectB(9,9);` remain distinct. Seed and drawn geometry play no part in discovery. A graph without Cleg must match an explicitly listed ordered adjacency.
- Expand game defaults before matching. Indexed fields fix the counts of seats, colors and turns. Turn order matters. A turn’s offered, protected and friendly colors and a color’s scoring owners are sets. The matcher also covers display colors, ko, suicide, scoring, forced passing, komi, initial stones, the ply cap and each placement limit.
- Apply the declared [field predicates](src/ai/matching.rs) directly. A limit can match any value, a list including `null` for unlimited, or an inclusive numeric range. The encoder’s choice of budget channels never restricts compatibility.

The [training description](src/ai/runner/mod.rs) parses one explicit matcher per model. Sources determine the self-play schedule. A fixed primary board can supply a default graph bound. The model’s `boards` metadata controls discovery. The optional `boards.training` metadata describes provenance. [Resume](training/Readme.md#continue-initialize-or-reuse-data) checks saved settings and state separately. Counts of distinct openings include actual limits, initial stones and adjacency.

When a player chooses a model, the [encoder](src/ai/encoder.rs) uses its saved options and checks the ordered input and output layouts. The selected model must accommodate the actual board’s vertex count. A [CNN](src/ai/grid.rs) also needs a distinct in-bounds grid cell for each vertex. A failure reports the concrete incompatibility. It never triggers resampling or changes the list of matching models. Each seat can use a different network, grid or history depth. Each binding owns its immutable topology. The [tensor contract](#the-inference-contract) keeps vertices and selection prefixes in game order.

`GET /api/ai` reports the server instance ID and a [public projection](src/ai/evaluators.ts) of the available files. Analysis replies include only the report and server instance ID. The browser refreshes discovery when this ID changes. Clients choose IDs, and the server looks up private bytes in memory. Checkpoint discovery updates only the file choices under each evaluator. A neural evaluator can remain selected with no matching files, but the form requires a compatible checkpoint before use. For existing online seats the [room](src/server/room.ts) preserves an unavailable requested ID, shows the temporary built-in evaluator and records each fallback turn. Git ignores local models. Weights stay out of game configurations, public assets, game records and compiled binaries.

### Server analysis, caching and move selection

The [remote request](src/ai/remote.ts) sends the resolved configuration, path events, actor, selection prefix, operation, settings and optional time allowance. It excludes local weights and match IDs. `POST /api/ai` accepts same-origin requests from loopback or signed-in clients. Play and ordinary review return one JSON response. Continuous review uses newline-delimited JSON with progress updates followed by a final report or error. The [analysis service](src/server/analysis.ts) has its own worker and accepts eight outstanding requests at most. It validates the algorithm settings and budget. The [review worker](src/server/ai-worker.ts) replays the line using the regular record reader, verifies the actor and requests a move or private analysis. That worker has no authority to submit a move. Cancelling drops queued work or stops the active worker. Clocked online AI seats use a separate worker.

The [report cache](src/ai/cache.ts) belongs to the browser tab or terminal. Its keys use the game tree object, node, ordered draft, host, algorithm, evaluator or engine ID, model identity and visit budget. Server results also use the server instance ID. A live revision change preserves an existing node's history. A replacement tree starts a fresh cache. Each tree retains up to 128 recent reports, fewer for wide boards. The cache excludes model bytes, selected moves and intermediate updates. Only a complete MCTS search can replace a fresh search for play. Temperature affects sampling after lookup. GTP evaluations are for display only. No analysis is saved in SQLite, browser storage or game records.

[MCTS move selection](src/ai/decision.ts) operates on complete candidates after equivalent paths have been combined. At temperature zero it takes the top-ranked candidate. At positive temperature T it samples with weights proportional to visits raised to 1/T. The recovery move and a verified immediate win take precedence. Reusing a report samples again. Consecutive play waits for each submission and any automatic outcomes to settle. It remembers whether the run started as a variation, independently of whether an existing move subsequently reaches the live node.

### Search tree

Search branches on [individual actions](#ai-search-and-training). Drafts share a position until Finish. A simulation completes at least one decision and follows automatic continuations and weighted chance outcomes. It allocates child statistics only on the selected path. PUCT combines policy weight, visit count and the acting seat’s value. First play urgency ordinarily decreases as more prior mass is explored. A full self-play root uses zero urgency reduction. The [node implementation](src/ai/tree.rs) keeps values in seat order, so a second turn by the same player needs no sign change. A sole winner gets +1, losers get −1, and drawn seats or tied leaders get zero. [KataGo selection](https://github.com/lightvector/KataGo/blob/d91ea855110dae533f0aada947b2b7d78cc8a4e1/cpp/search/searchexplorehelpers.cpp)

[Reports](src/ai/report.rs) aggregate paths that encode the same complete move without sharing search nodes. A direct terminal win takes priority over visit counts. A favorable chance sample cannot establish a guaranteed win. The principal variation follows the most visited encoding of each ranked move, skips automatic steps and stops before chance. Values for the current player accompany each candidate, and the protocol also retains the full seat vector. Go and Quantum Go can collect ownership counts at search leaves for the current request. Unsettled collapses contribute no ownership vote.

The evaluator’s [policy](src/ai/policy.rs) controls PUCT, first-play urgency and adaptive scaling. The caller supplies a [root policy](src/ai/search/root.rs) for one budget. Standard search delegates to the same selection as interior nodes. [Self-play](src/ai/selfplay/mod.rs) can modify priors at a fresh root, require more visits to expanded actions and observe backed-up values for that decision. Interior nodes and inference requests carry no training flags. The [draft](src/engine/moves.rs) gives search and replay the same ordered list of legal actions, including Finish when permitted.

The [runner](src/ai/runner/decision.rs) owns budgets, sampling streams and the lifetime of a search. A full self-play search uses [temperature and noise](src/ai/selfplay/noise.rs) and prioritizes an already visited action while its count is below `√(coefficient × prior × root visits)`. Unvisited actions compete through PUCT, as in [KataGo](https://github.com/lightvector/KataGo/blob/d91ea855110dae533f0aada947b2b7d78cc8a4e1/cpp/search/searchexplorehelpers.cpp#L153-L226). A cheap search skips all three changes. Both training and standalone self-play resolve the [same exploration defaults](src/ai/selfplay/defaults.json) in Rust and record the result in the search plan.

For neural evaluation, the decision node tracks the sum of squared deviations of the acting seat’s backed-up values from their running mean. With at least two visits, search scales the exploration bonus using their estimated standard deviation. The estimate includes a prior to stabilize small samples. Heuristic search keeps a fixed exploration constant.

After interactive play or a paired match move, promote the matching descendant, including any recorded chance outcomes, and release other paths. Self-play discards the tree after each decision and keeps the prediction cache. Each policy row therefore reflects that decision’s budget. A changed root, incompatible prefix or different model resets the tree. A promoted root can include its original leaf evaluation in its visit total. That evaluation did not visit an outgoing edge. [KataGo subtree reuse](https://github.com/lightvector/KataGo/blob/d91ea855110dae533f0aada947b2b7d78cc8a4e1/cpp/search/search.cpp#L403)

Search divides large budgets into batches based on board size. Each batch starts at [`Game::simulation_root`](src/engine/game.rs). The default clones the selected position. Go and Quantum Go also fork the history manager. A [private index](src/games/go/history/index.rs) reads the recorded IDs through an immutable snapshot and assigns new IDs only to simulated positions. Simulated siblings can share an ID, while each path keeps its own ancestors and seen set. Completing, cancelling or failing a batch drops the temporary boards and index together. The search tree retains statistics across batches. [Goes](https://github.com/PratherConid/Goes/blob/ade2f858879f2aa22bf4f957d3133a77f6f62657/ai/src/mcts/mcts.cpp#L340-L344) similarly gives a search its own manager and [copies the root history](https://github.com/PratherConid/Goes/blob/ade2f858879f2aa22bf4f957d3133a77f6f62657/ai/src/game/board_state.cpp#L652-L669) into it.

On wide nodes, retain explored edges and regenerate the remaining legal list and priors on demand. Stable action order and a deterministic evaluator keep the selection sequence intact. The [search tests](src/ai/tests.rs) compare a compacted tree with uninterrupted search.

An automated player can need a recovery move if a legal action restores the same turn. [Quantum Go](src/games/quantum-go/ai.rs) recommends a pass after three consecutive failed attempts. The retry count belongs to the position and survives intermediate collapses. The [host](src/ai/protocol.ts) and the native runner use the same game-supplied fallback. It never overrides a partial draft or removes any actions from analysis. The training runner omits targets for these recovery decisions.

**Graph search is deferred.** Each path keeps its own visits and values, even when two boards look identical. Sharing search nodes would require a definition of equivalent future play covering the actor, draft, repetition history, move limits and pending resolutions, plus handling for cycles and separate edge visit counts. [Go superko example](src/games/go/history.rs) · [KataGo graph search notes](https://github.com/lightvector/KataGo/blob/d91ea855110dae533f0aada947b2b7d78cc8a4e1/docs/GraphSearch.md)

### Evaluation and training

Each game's Rust AI module implements [Evaluate](src/ai/evaluation.rs). Its `evaluators()` method registers scorers for MCTS. Its `samplers()` method registers independent algorithms that choose complete moves. The [registry](src/ai/registry.rs) checks that IDs are unique within the game and that the first evaluator, the MCTS default, works without a file. Rust returns the sampler IDs and each evaluator’s ID, display label and optional encoder ID during initialization. [Host discovery](src/ai/evaluators.ts) attaches a possibly empty list of compatible checkpoints to each evaluator in registry order. Switching evaluator IDs, checkpoint IDs or weights clears the agent’s search tree.

To add a built-in evaluator, register a factory in the game's AI module. [Chess](src/games/chess/ai.rs) registers `Registration::builtin("material", "Material only", |_| Box::new(Self::material_only))`. A factory can return a scoring function or a stateful implementation of `Evaluator<G>`. Both receive the typed game, position, draft and legal actions. The shared adapter validates seat values and normalizes logits in legal action order. MCTS never switches on game or evaluator IDs.

Use `Registration::prepared` for a scorer that needs immutable data derived from the game configuration. The registration runs its preparation function on first use and shares the resulting table with subsequent analyses, seats and branches in that Rust game instance. Listing evaluators costs no preparation work. A new game instance gets a fresh registry. Search trees and per-move positions hold no copies of the table.

Chess **Positional** uses [a table of activity bonuses](src/games/chess/ai/activity.rs) for both position values and move preferences. Rectangles and cylinders retain their file and rank formulas. On hexagons and arbitrary graphs, let `d` be a vertex's mean shortest-path distance to the other vertices in its connected component. The centrality score is `C = (max d − d) / (max d − min d)` within that component. Isolated vertices and components where all means are equal get zero. Advancement `P` runs from zero to one along the board's original `x1` range for White and in reverse for Black. A single rank gives both sides zero advancement. Knights and horses get `0.56 C`, bishops get `0.28 C`, and pawns and soldiers get `0.45 P + 0.35 C²`.

Grid preparation takes linear time. On other boards, one breadth-first traversal per vertex takes at most `O(V(V + E))` time and `O(V)` extra space. The scorer looks up each bonus in constant time.

[Position scoring](src/games/chess/ai/coverage.rs) also measures both sides on the current board. A [combined Datalog query](src/games/chess/program/query.rs) per side shares intermediate facts between movement and attack rules. This works for custom pieces whose movement and attack targets differ. The four measures affect the position value. Legal moves and their policy weights still come from the ordinary move list.

| Measure | Definition | Weight in pawns |
| --- | --- | ---: |
| Mobility | Pseudo-legal moves before checking royal safety. Count each promotion destination once per pawn. | 0.6 |
| Control | Distinct vertices attacked by at least one piece, including friendly occupied vertices. | 0.5 |
| Coordination | Friendly pieces defended by at least one other piece. | 0.4 |
| Royal safety | Fraction of the king's or general's attack targets also controlled by the opponent. An empty target set gives zero pressure. | 4.0 |

The first three terms use `(White − Black) / (White + Black + 2)` to keep their scale bounded on large boards and soften differences in small endgames. Royal safety adds four times the difference between Black's exposure and White's, in pawns. For example, controlling half of Black's royal zone while Black controls none of White's adds two pawns to White's evaluation. Direct check and the largest immediate legal material gain are scored separately. MCTS explores possible recaptures.

Every game provides **Random** through `Game::random_move`. The same function serves the `s` command, random openings and AI play. An AI request can include a partially selected move. When draft branches have different numbers of continuations, weight each branch by its number of complete moves. Register extra sampling algorithms with `MoveSampler` in `samplers()`. The browser, server, terminal and offline runner call the same Rust picker. Sampling algorithms have no evaluator, checkpoint, search budget or cached analysis. [Go](src/games/go/ai.rs) checks the stored group roots of adjacent stones to recognize single-point eyes on any graph, including groups connected by long paths.

### Neural evaluation

A [neural registration](src/games/othello/ai/mod.rs) supplies a [versioned encoder](src/ai/encoder.rs). Its concrete [codec](src/ai/scorer.rs) owns the [contract](src/ai/model.rs), feature calculation and value perspective. The game defines how its action IDs map to policy outputs and supplies optional terminal labels. [Othello](src/games/othello/ai/neural.rs) uses 16 features per vertex and a scalar for the acting seat. [Go](src/games/go/neural.rs) uses graph and vertex features, the turn, consecutive passes and optional budget and history inputs, a vertex head, color and Finish choices and one value per seat.

[Search](src/ai/search.rs) can suspend a traversal on a neural evaluation. A [task](src/ai/task.rs) retains the stack of awaited operations and its rule positions. A built-in evaluator runs directly. A neural miss yields an observation. Rust checks and decodes the reply, masks it against the exact legal actions and backs up the simulation once. [Prediction caching](src/ai/predictions.rs) compares complete inputs, including topology, within a model. Immutable static inputs carry a cached hash. Hits still require exact input equality and each shared allocation counts once toward the cache budget. Entries contain raw predictions before legal masking and search noise. A cache hit never merges rule states or tree statistics.

- [Interactive play](src/ai/analysis.rs) returns a report or a ticket and the next input. The host resumes with that ticket or cancels the search. [ONNX Runtime](src/ai/inference.ts) loads lazily in the caller's execution context. Browser workers default to WebAssembly. The page can request WebGPU with `?inference=webgpu`. The worker falls back to WebAssembly on failure. The terminal and Node workers use the CPU. A worker retains its two most recently used model sessions. The client omits bytes only for IDs the current worker has confirmed. Restarting the worker invalidates those IDs. A remote review starts an independent search tree.
- [Self-play workers](src/ai/runner/worker.rs) advance independent games until a search needs a prediction. The [bounded queue](src/ai/batch.rs) merges identical in-flight inputs, packs mixed-size graphs and routes replies by worker and slot. The [binary pipe](src/ai/runner/python.rs) carries flat tensors once per batch to a [resident Python worker](training/serve.py). PyTorch runs one forward pass for the entire batch. CPU and CUDA use the [same network factories](training/architectures.py) as training.
- The [initializer](src/ai/runner/training/run.rs) saves the learner's starting weights in `initial.pt`. Fresh self-play uses the [native runner's uniform evaluator](src/ai/runner/lineup.rs). Each legal next action has the same prior before exploration. Each seat has zero estimated utility until search finds evidence. Terminal outcomes still use the rules. This requires no inference worker and leaves the interactive registry unchanged. A warm start uses its supplied network for both play and optimization.
- The [trainer](src/ai/runner/training/mod.rs) verifies indexed games in Rust and samples decisions from a bounded window. The [schedule](src/ai/runner/training/settings.rs) assigns the first `search.initialGames` indices to iteration one, then `search.games` indices per iteration. Each collection pins its range and evaluator through retries. The default [teacher policy](training/Readme.md#choose-the-self-play-teacher) uses the latest committed candidate after the first update.
- The [run store](src/ai/runner/training/store.rs) has one writer. It stages artifacts, links each commit to the preceding manifest and publishes the latest pointer last. A valid collection without an update advances task indices and commits the window, sampler and optimizer state while preserving both model pointers. The [sampler](src/ai/runner/training/sampling.rs) carries an unaffordable draw across iterations by raw and feature digest, even if its game leaves the active window. [Archive verification](src/ai/runner/training/archive.rs) checks the entire committed history separately from resume.
- [Comparison](src/ai/runner/training/promotion.rs) pins file opponents by content and checks the actual participants in the recorded games. [Scoring](src/ai/runner/evaluate.rs) uses complete reversed pairs. Each game must have a player decision and both players must participate across the pair. Missing evidence makes promotion inconclusive. The incumbent stays in place. See [paired evaluation](training/Readme.md#paired-evaluation).

### Training and neural operations

The Rust command `boards-ai train` owns the experiment. The [search plan](src/ai/runner/plan.rs) distinguishes a self-play search with full and cheap visit budgets from a paired match with a visit or time budget. Training and standalone commands use the same generation API. Scheduling, record verification and recipe audits use the explicit plan variant to decide whether two tasks share an opening. Only the runner knows how to validate and execute a plan.

The [Rust training loop](src/ai/runner/training/mod.rs) calls two local services through pipes. Each service owns a model on one device.

- A [predictor](training/serve.py) loads a fixed checkpoint and evaluates batches. Self-play and matches can use different checkpoints and backends.
- A [learner](training/learn.py) resolves the network, creates its parameters and optimizer, loads weights or restores neural state, and executes one [optimizer step](training/optimizer.py) or evaluation per minibatch. It can freeze a reference for surprise weighting, report accumulated diagnostics, save state and export selected weights. It receives explicit destinations for staged files.

The [learner client](src/ai/runner/python/learner.rs) checks the `boards-learner-v1` greeting and compares resolved ports at creation. Messages use a little-endian 64-bit length and a JSON header. Batch requests append contiguous tensor bytes in [schema order](src/ai/tensors.json). Supervised batches add sparse legal indices, row indices, policy probabilities, row weights, utility, temporal and ownership targets. The learner returns a result or an error. A failed update aborts the session. Recovery resumes from the last published commit.

Rust selects whole decisions, orientations, weights for evaluation, and the learning rate. PyTorch performs tensor transforms, differentiates the loss, clips gradients and updates AdamW and any moving average. The [native sampler](src/ai/runner/training/sampling.rs) and schedule live in `state.json`. Weights, optimizer tensors and PyTorch random states live in `state.pt`. Publishing the two together keeps the next draw and the next update aligned. Python never reads recipes, game records, dataset snapshots or the run pointer.

### The inference contract

A [game registration](src/ai/registry.rs) owns its encoder and decoder. Rust describes the game ID, rules revision, encoder version, ordered input and output channels, the game-specific `gameConfigMatcher` and optional `grid` in [`boards-model-v3`](src/ai/model.rs). [Python](training/architectures.py) owns the architecture settings and builds the layers. Both Go and Othello can use graph and grid inputs. The game codec maps terminal utilities to the same value perspective it decodes during play. The trainer checks the exact target shape before evaluating the loss. The [exporter](training/portable.py) writes the specification to the ONNX `boards` metadata entry. The game must change its rules revision when rule semantics change and version its encoder when channel meaning or order changes, even if tensor shapes stay the same.

[Boards](src/ai/batch.rs), [Goes](https://github.com/PratherConid/Goes/blob/515d8d00ff6efa280737ee9cd841b2baeb34ecd7/ai/src/mcts/nn_server.cpp#L24-L81) and [KataGo](https://github.com/lightvector/KataGo/blob/d91ea855110dae533f0aada947b2b7d78cc8a4e1/cpp/neuralnet/nneval.cpp#L791-L944) batch independent evaluations. Boards keeps one sequential traversal per game and groups requests by inference service. A service fixes the model and device. Its queue limits pending work, packed bytes, batch size and wait time. Training and inference share the [Rust tensor packer](src/ai/tensors.rs) and [wire layout](src/ai/runner/python/pack.rs).

[Tensor definitions](src/ai/tensors.json) fix names, wire order, types, dynamic axes and widths. [Rust](src/ai/ports.rs) and [Python](training/ports.py) resolve widths from the codec and grid and compare their results at worker startup. ONNX can omit optional unused inputs. The [ONNX reader](src/ai/onnx.rs) supplies the remaining ports to the browser and terminal.

The [native pipe](src/ai/runner/python.rs) starts with a length-prefixed JSON reply identifying the `boards-batch-v2` protocol, resolved tensor shapes, model digest, specification, runtime and device. A batch request starts with three little-endian 64-bit counts for boards B, real vertices N and directed edges E. The [worker](training/serve.py) reads the following contiguous arrays in order. Replies start with a byte length. The browser and Node hosts use the same named tensors for one observation at a time. An optional [watchdog](src/ai/runner/python/process.rs) bounds each model handshake or batch exchange, including pipe writes. It terminates and reaps a stalled worker. The collection can recover previously completed games.

| Payload | Arrays in wire order |
| --- | --- |
| Common prefix | `nodes[N,V]`, `context[B,G]` |
| Graph suffix | `sources[E]`, `targets[E]`, `degree[N,1]`, `graph[N]`, `sizes[B,1]` |
| Grid suffix, E = 0 | `slots[N]`, `geometry[B,S,1+p^d]` |
| Reply, float32 | `sites[N]`, `extras[B,A]`, `values[B,U]` |

The game specifies ordered channel names in two groups.

- `layout.inputs` lists V features per vertex (`vertex`) and G features per board (`global`).
- `layout.outputs` lists A extra actions (`extras`), U utility channels (`values`) and the per-vertex classes for optional `ownership` training. The tensor schema fixes `sites` at one policy logit per vertex.

Indices in `sources`, `targets`, `graph` and `slots` use int64. All other arrays use float32. Graphs form disjoint components. Edge endpoints include the component's vertex offset and `graph` maps each vertex to its sample. Zero edges, isolated vertices and zero global features are valid. For a CNN, S is the product of the d side lengths and p is `connPx`. Each slot includes the board offset `b × S`. Rust validates output lengths, finite logits and bounded utilities before caching. See the [export checks](training/portable.py).

### Go observations and history

Both Go networks use [`go-graph-v4`](src/games/go/neural.rs) and retain vertex order. As in the [Goes input descriptor](https://github.com/PratherConid/Goes/blob/c817ad98337f2106453feeec7073a69d37fb6736/ai/src/model/input_descr.cpp), the [model descriptor](src/games/go/neural/descriptor.rs) fixes the input layout. The model stores ordered observation channels in `layout.inputs`, widths and optional history depth in `encoderOptions`, and any CNN geometry in `grid`. The [game history](#generalized-go-positions) serves interactive inference, self-play, speculative moves and replay.

**Vertex channels.** With C colors, [`stoneOccupancy`](src/games/go/neural/vertex.rs) has C bits in color order followed by empty. Exactly one bit is set. Next come C legal placement bits, B liberty channels and `groupSize`. B is the bit length of [`nBound`](training/Readme.md#go-vertex-bound). The width so far is `2C + 2 + B`. If any accepted turn can offer multiple colors, Boards reserves one `selected` bit to mark the site awaiting a color choice. The saved `includeSelection` setting keeps that channel in every draw, including games with only one choice per turn. [`--past-occu N`](training/Readme.md#go-occupancy-history) appends N occupancy blocks of width `C + 1`, newest first.

**Groups.** The [current turn](src/games/go/movement.rs) determines which neighboring colors grant liberties. L counts distinct adjacent empty vertices and distinct adjacent stones of other colors marked friendly. A vertex touching several members counts once. Protection alone adds no liberties. For k from 0 through B − 1, `liberty.k = max(0, 1 − L / 2^k)`. Every group member receives these values and `groupSize = members / nBound`. Empty vertices use L = 0 and size zero.

**Global channels.** For a turn cycle of length T, two one-hot blocks encode the current turn (T channels) and consecutive passes (T + 1 channels). Then come per-player placement budgets in color and seat order, followed by global budgets in color order. [Encoder options](training/Readme.md#go-placement-budget-inputs) select each block independently. An omitted block uses no channels. A block of width W uses one finite-limit bit followed by W ramps using the liberty formula with the remaining allowance in place of L. Unlimited play sets the whole block to zero. An exhausted finite limit sets the bit and all ramps to one. [Goes feature construction](https://github.com/PratherConid/Goes/blob/c817ad98337f2106453feeec7073a69d37fb6736/ai/src/model/features.cpp#L283-L390)

**History.** At ply p, historical block k reads the board at `max(0, p − k)`, for k from 1 through N. For example, after one placement and one ordinary pass, the current board and the first historical board agree. The second and every earlier block hold the actual opening, including setup stones. This follows the [Goes occupancy encoding](https://github.com/PratherConid/Goes/blob/ade2f858879f2aa22bf4f957d3133a77f6f62657/ai/src/model/features.cpp#L315-L327).

For two colors on 5×5, vertices are 0–24, color slots are 25–26 and Finish is 27. At the empty draft Finish means pass when allowed. If several colors are legal at site 18, the probability of stone 2 there is `P(18) × P(26 | 18)`. Rust masks each prediction to the actual legal action list. A forced step needs no policy target. See [serialized actions](#serialized-actions).

Two previous boards cannot encode superko. On the line A–B–C–D–E, start empty with Black first, alternating turns, forced passes only, situational superko, no suicide, zero komi, area scoring and a nine-ply limit. These branches agree at ply seven on the current and two previous boards, actor, captures, passes and legal choices.

| First seven plies | Next legal choices for White | After White plays C | Result at ply 9 |
| --- | --- | --- | --- |
| `A E C B D E D` | A or C | Black must play A | Black wins 5–0 |
| `A E D B C E D` | A or C | Black must pass | White wins 3–2 |

In the second branch, playing A would repeat ply three. The [encoder tests](src/games/go/neural/tests.rs) show that a depth of two gives identical observations at ply seven, while eight distinguishes these branches. No fixed depth represents arbitrary superko history. The [Go engine](#generalized-go-positions) checks the complete branch independently of the model. Prediction reuse never establishes state equivalence.

### Neural networks

- The [residual graph network](training/networks.py) concatenates vertex features and per-board context. Each block combines the vertex state, mean neighbor message, degree and current board mean. An isolated vertex gets a zero neighbor message. Two linear layers with a ReLU and layer normalization produce a residual update. The network applies ReLU after addition. A per-vertex head scores sites. Mean pooling supplies the extra action and value heads.
- The [residual CNN](training/convolution.py) shares one implementation for 2D and 3D. [Rust](src/ai/grid.rs) translates and rounds the original embedding using the [configured scale](training/Readme.md#size-a-grid). Axis zero is contiguous. For example, a 3D cell has index `x + W × (y + H × z)`. Channel zero marks real vertices. The [edge rasterizer](src/ai/grid/raster.rs) samples along each segment's longest axis, interpolates across adjacent subpixels and combines overlapping weights by maximum.
- The CNN follows [KataGo’s separate spatial and global projections](https://github.com/lightvector/KataGo/blob/d91ea855110dae533f0aada947b2b7d78cc8a4e1/python/katago/train/model_pytorch.py#L3863-L3866). A padded 3×3 convolution (3×3×3 in 3D) processes vertex features and geometry together. A linear layer projects the global features once per board. Both layers omit bias. The CNN adds the global projection at real vertices before ReLU and skips that branch when there are no global features.
- The CNN’s residual blocks preserve grid size and compute `ReLU(h + Conv2(ReLU(Conv1(h))))`. Holes can carry spatial signals through the convolutions. Only real vertices enter attention pooling for extra actions and mean and maximum pooling for seat utilities. Gathering by slot returns site and ownership rows to vertex order. Both Go networks use tanh for values. A [named output](training/outputs.py) makes ownership and the three temporal projections optional. The [inference wrapper](training/networks.py) skips these heads for both PyTorch self-play and ONNX export.
- [Othello](src/games/othello/ai/neural.rs) encodes relative occupancy, mobility, edges and corners, adjacent discs, phase and flips. The pointwise model shares a hidden layer across sites, scores sites individually and divides the sum of value contributions by the square root of board size. The decoder converts the actor's scalar to opposing seat values. A forced pass bypasses the network.

### Self-play records and replay

A [source](src/ai/runner/recipes.rs) supplies a fixed configuration, a [generated setup](src/engine/generated.rs) or the path to a node in a recorded game. The [scheduler](src/ai/runner/schedule.rs) assigns source quotas by task index. [Versioned streams](src/ai/runner/streams.rs) derive samples from the run seed, split, task or pair index, stream label and draw index. The board and secondary setup seeds are separate 32-bit draws. Opening and actual chance draws are independent of search, exploration, budget choice and move sampling. Paired games share a setup and opening and swap seats. Search proceeds independently in each game.

The [game adapters](src/engine/generated.rs) receive a generated board and a setup seed. Games own the opening, face selection and rule configuration. Shared code tracks the board program, seeds and assets. The [runner](src/ai/runner/lineup.rs) resolves each requested evaluator against the particular setup. One player may control every seat. Paired comparisons use two players and record both seat assignments.

**Keep one finalized training record per game.** As in the [Goes replay buffer](https://github.com/PratherConid/Goes/blob/c817ad98337f2106453feeec7073a69d37fb6736/ai/src/training/replay_buffer.cpp#L12-L84), the buffer stores the record that supplies minibatches. The [collector](src/ai/runner/training/collection/mod.rs) receives the completed game directly after the writer flushes its recovery line. [Verified replay](src/ai/runner/replay.rs) checks the trajectory and builds a [`GameRecord`](src/ai/runner/game_record.rs) for the learner. Recovery and offline import use the same verification and target computation. The raw trajectory retains the search evidence so another learner can derive different observations or policies.

| Scope | Stored once in `GameRecord` |
| --- | --- |
| Game | Graph or grid inputs and final ownership |
| Decision | Final utility, temporal targets and game phase |
| Trained prefix | Observation, prefix length and normalized probabilities for all legal actions, including zero-weight choices |

The [record store](src/ai/runner/training/data/features.rs) retains the finished object in memory when it fits and writes that same structure to MessagePack. The [window](src/ai/runner/training/data/window.rs) freezes the game order and builds one [family index](src/ai/runner/training/data/coverage.rs) for coverage and sampling. [Minibatches](src/ai/runner/training/batches.rs) pin games by reference and select decisions and rows by index. Only the [tensor packer](src/ai/runner/python/labels.rs) repeats shared labels for the learner. Only the [replay command](src/ai/runner/replay_cli.rs) flattens observations for JSON inspection.

Each [`boards-selfplay-v7` record](src/ai/runner/record.rs) contains a single played path. Three identities keep recovery, sampling and validation independent.

- `(run, split, index)` identifies one scheduled task. [Offline imports](src/ai/runner/training/collection/retrain.rs) count identical records for the same task once and reject conflicts.
- The [source declaration](src/ai/runner/recipes.rs) supplies a stable family ID for sampling. The pool index controls scheduling. Reordering declarations or re-encoding a trajectory leaves its family intact.
- A [saved game](src/games/catalog.ts) carries a lineage ID through revisions, copies and branch selection. Native extraction propagates it. Generated records derive an ID from the recipe, seed, split and task. The [split ledger](src/ai/runner/training/data/splits.rs) binds either lineage or topology to one partition, stores only additions, and transfers known assignments across compatible warm starts. A detached checkpoint without a readable split history cannot certify independent validation.

| Unit | Stored information |
| --- | --- |
| Game | Run, split, index, seed, stream, rules and action versions, source index, recipe digest, family, saved-tree lineage when applicable, resolved configuration and SHA-256 digest, recorded starting length, learner encoder and options when applicable, seat assignments, players identified by their MCTS evaluator and policy or their sampling algorithm, search parameters, result, utilities and optional terminal labels. Generated boards also identify their program, seed and asset digests. |
| Event | A `rule` event in the same format as the game tree. Only a move has a `trace` with rule ply, ordered selections through Finish and decision type. Searches record budget type, new and inherited visits and the root mean in seat order. Self-play stores complete path counts before merging permutations. Chance events identify the outcome. |
| [Conditional policy example](src/ai/runner/targets.rs) | Parent event index, rule ply, actor, draft prefix, selected next action, every legal ID including unvisited choices, raw counts and prefix weight. For a genuine root choice, save the final exploration scale and the prior, mean and population variance for each visited action in mask order. |

[Rust replay](src/ai/runner/replay.rs) starts from the resolved configuration without loading a teacher or generating a new board. Ordinary replay uses the recorded player modes. Collection additionally resolves the scheduled teacher and checks its identity, policy, encoder and weight digest. The optional [audit](src/ai/runner/regenerate.rs) regenerates the source separately to detect drift. The [verifier](src/ai/runner/verify.rs) checks the ordered path against the structured move, validates each example in its parent position, checks masks and visits against exact sampled paths, recomputes policy weights and verifies terminal supervision. A terminal start can yield zero examples. A runner event limit aborts the job without manufacturing a game result.

- **A learner can change its inputs.** The [learner settings](src/ai/runner/encoding.rs) govern feature extraction. Each teacher uses its own model contract during search. To change the learner’s history depth, replay the events through the new encoder. This preserves trajectory identity and conditional targets. A paired match has no learner.
- **Order matters.** Dots and Boxes stores an edge with sorted endpoints. The selected path can be 7 then 6 even when the move stores [6, 7]. Reconstructing selections from the move would change the conditional targets.
- **A ply can span events.** Quantum Go can resolve several groups in one ply. A retryable placement can also advance the rule ply while the UI still displays the previous completed ply. Examples refer to the parent event index and the verifier checks the rule ply there. A chance outcome never creates a player target.

#### Deriving targets

[Policy reduction](src/ai/selfplay/policy.rs) uses the same PUCT scale S as the search. Among visited children, keep the leader maximizing `n − 1 + 2P` for visits n and root prior P. Given its final score B, another child with mean Q below B needs at most `ceil(max(0, S × P / (B − Q) − 1))` visits. Keep its raw count if lower or if Q reaches B. [Move sampling](src/ai/selfplay/sampling.rs) distributes the remaining mass proportionally over completed paths below that action, combines equivalent moves before temperature sampling and retains a concrete path. Later prefixes use unmodified conditional counts.

The [confidence adjustment](https://github.com/lightvector/KataGo/blob/d91ea855110dae533f0aada947b2b7d78cc8a4e1/cpp/search/searchresults.cpp#L197-L241) can boost one training label using the root actor’s variance and a maximum-variance prior for small samples. Each simulation has unit weight. The played distribution is fixed before the boost. Rust supplies both reduced and confidence-adjusted weights with the raw record. [Training](training/Readme.md#how-training-examples-are-formed) selects and normalizes its policy target, so changing the objective requires no further search.

[Temporal targets](src/ai/runner/game_record.rs) use a single reverse pass. Initialize each horizon with the final seat vector. At each searched decision, interpolate toward that root’s mean using an area-dependent factor from [Goes](https://github.com/PratherConid/Goes/blob/d6cc22a938b42d8e6c9257def534f68a9b5e13b1/ai/src/training/self_play.cpp#L18-L40). Cheap searches update the recurrence even though they create no rows. Recorded moves, forced transitions, chance outcomes and unsearched openings leave it unchanged. Only then does the [value codec](src/ai/scorer.rs) map each vector to the learner’s perspective. All prefixes share the same labels and split one unit of decision weight.

See [training and deployment](training/Readme.md) and [open experiments](Issues.md#ai-search-and-training).

## Contract checks

When testing or benchmarking AI engines on this laptop, **limit total parallelism to 15 workers**. Count concurrent test jobs, self-play, search and inference workers together, including threads started by numerical libraries.

The headless runtime, local workspace and online server share the same rules. Run `npm test` to check both the native and WebAssembly builds through the [shared host adapter](src/engine/adapter.ts). Run `npm run test:browser -- /path/to/chromium` to exercise the browser workflows.

| Boundary | Check |
| --- | --- |
| Capability declaration to consumers | Give an implementation a different ID while keeping its capabilities fixed. Verify that the same operations remain available. Then keep the ID and remove one optional capability. Check that the UI, request validation and execution agree on what still works. For example, a [GTP engine](#external-engines) can report visit counts even when it cannot accept a visit budget. |
| Board to game | Build the same seeded graph twice and verify identical vertex order. Change the camera or layout and verify the same moves and results. |
| Input to rules | Compare direct decisions with their Select/Finish sequences. Cover forced pass, castling, all four chess promotions, a compulsory checkers multi-jump, and a Quantum Go pair with an optional third site and a subsequent owner choice. |
| Rules to viewer | Compare the action and event views for positions that look identical to an actor. Verify that spectator views omit private information and unfinished selections. |
| Host to replay | Create two continuations from the same node and replay each independently. Replay a random group resolution with its recorded outcome. Retry an accepted submission and verify a single commit. Rewind past a Goes resignation and verify the carried resignation, the preserved old line, and the new revision. |
| Search to game | Given the same initial position, decisions, and sampled outcomes, verify that a search branch and live play reach the same status and result. Check that separate superko histories can produce different legal moves on an identical board. |
| Search to evaluator | Compare one request alone and in a mixed-size batch. Reuse raw scores with two different legal masks and confirm that each search can select only its own legal actions. |
| Self-play to training | Replay a decision with an optional Finish and a forced continuation. Check the target at each choice, the shared decision budget and the final value for each seat. |

## Move formats

Use two representations of the same decision.

- A **structured move** groups a player's completed selections into typed fields for the rules engine.
- A **serialized action sequence** builds that move through two game-independent inputs. **Select** chooses a vertex on the board graph or an item in a finite option palette. **Finish** submits the move.

For example, selecting a vertex and finishing places a stone in Go. Selecting two vertices and finishing can place an entangled pair in Quantum Go or relocate a piece in chess. The ruleset gives the selections their meaning.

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
| Place a Quantum Go group at A and B | `sites: [A, B]` |
| Resolve a Quantum Go group by keeping A | `keep: A` |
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

The browser and terminal keep a **draft** against the current committed state. Both use [completeSelection](src/core/move.ts) to append Finish after a human selection when the move is complete and no more selections are available. If the player can still extend the move, the draft stays open. The `pass` command requires `finishKind` to be `"pass"`, in which case Finish submits the empty move. AI search selects Finish explicitly. Every complete action sequence ends with the Finish ID.

- **Legality.** Enable a Select only if a permitted completion remains. A draft can offer Finish and more selections at the same time. For example, with the default Quantum Go sizes, a player who selected one non-touching site can finish or add a second. During owner resolution, only the sites of the highlighted group are available. The adapter can get viable selections from legal moves or query the rules for continuations directly. With hidden or uncertain state, positions that give the actor the same information must give the same mask for the same draft. The rules resolve submitted attempts at Finish.
- **Turn boundaries.** All selections in a draft belong to the same actor. They leave the board, move history and random state untouched. A running turn clock continues. Discard the draft if its base state changes before submission.
- **Bounds and round trip.** Each ruleset bounds the number of selections per move. Every accepted Select advances the draft toward completion. The canonical encoding selects unordered sites in vertex-table order and follows the schema's order for independent fields. Walking a canonical sequence from an empty draft produces exactly one decision and consumes its final Finish. Reject incomplete sequences and actions after Finish. A human UI can edit locally and submit the canonical sequence once the selection is complete.

### Worked examples

In the examples below, `select(x)` chooses a vertex or an option from the current palette.

| Game | Action sequence | What Finish submits |
| --- | --- | --- |
| Go | `select(D4) → finish` | Place the turn's stone at D4. |
| Goes with several legal colors at D4 | `select(D4) → select(red) → finish` | Place a red stone at D4. |
| Go pass | `finish` | Pass from an empty draft. |
| Quantum Go | `select(A) → finish` or `select(A) → … → select(N) → finish` | Place an ordinary stone or an entangled group of an allowed size. |
| Quantum Go resolution | `select(A) → finish` | Keep A and remove the group’s other stones. |
| Chess | `select(e2) → select(e4) → finish` | Move the pawn from e2 to e4. |
| Chess underpromotion | `select(e7) → select(e8) → select(knight) → finish` | Move to e8 and promote to a knight. |
| Checkers double jump | `select(b2) → select(d4) → select(f6) → finish` | Capture the pieces on c3 and e5 in one move. |
| Othello | `select(c4) → finish` | Place a disc and flip the bracketed discs. |
| Gomoku | `select(H8) → finish` | Place the current color's stone at H8. |
| Gomoku with Swap2 | `select(H8) → select(H9) → select(I8) → finish` | Submit the opening black, white, and black stones in order. |

Boards indexes standard chess squares by rank with `a1 = 0`. Its option slots are queen, rook, bishop, knight, and claim draw, in that order. The underpromotion sequence is `[52, 60, 67, 69]`.

### Ruleset coverage

- **Goes.** Selection works on every configured finite graph. The turn list determines the actor and offered colors. Keep the turn-list index in the position because the same seat can appear more than once, and Goes' situational superko checks the turn-list index as well as occupancy. Rules enforce protection, friendliness, placement limits, superko and suicide. In forced-pass mode, offer Pass only when every offered color has no legal placement. Apply Pass through the rules as it can capture stones in Goes. Scoring modes, color-to-player credit, komi, ply limits and passes inserted for resigned players also belong to the rules. An out-of-turn resignation can enter through the match interface. [Goes rules](https://github.com/PratherConid/Goes/blob/515d8d00ff6efa280737ee9cd841b2baeb34ecd7/Readme.md) · [Goes board state](https://github.com/PratherConid/Goes/blob/515d8d00ff6efa280737ee9cd841b2baeb34ecd7/shared/boardState.ts)
- **Quantum Go.** Search treats an owner’s choice as a decision by that seat. Random resolution can use a chance node or a sample from the currently affected group. [Resolution and scoring](#quantum-go-positions)
- **Chess.** Ordinary captures, en passant and castling all use the same ordered pair. Standard castling selects the king's starting and ending squares. Chess960 castling selects the king and its rook and records the chosen side. The rules supply the rook move, en passant capture, check and termination. Require a promotion option before Finish when a pawn reaches the last rank. A draw claim uses an option plus Finish, with the usual square and promotion selections when the player declares an intended move. The rules adjudicate the claim. [FIDE Laws of Chess, Articles 3 and 9](https://handbook.fide.com/chapter/E012023)
- **Checkers (English draughts).** Store the starting square followed by the ordered landing squares. When a capture exists, the rules offer only capturing continuations and require the same piece to complete its jumps. Crowning ends the move for a man that reaches the king row. The action vocabulary is unchanged as the draft grows. International draughts can use the same ordered selection format with its own board, king mobility, and maximum-capture rule. [WCDF rules, §§1.15–1.21](https://wcdf.net/rules/rules_of_checkers_english.pdf#page=4) · [FMJD variants](https://www.fmjd.org/variants/)
- **Othello.** Store the chosen square. The rules scan the board's directional lines, allow a placement only if it brackets opposing discs, and flip every bracketed line. Resolve a forced pass as an automatic rule transition when only the other player can move. End the game when neither player can move. [World Othello Federation rules](https://www.worldothello.org/about/about-othello/othello-rules/official-rules/english)
- **Gomoku.** Ordinary play stores one intersection. The rules check lines through that intersection against the configured `winLength` (default 5). Freestyle accepts longer lines, while exact and Swap2 require the specified length. Swap2 uses an ordered list of intersections for multi-stone openings. The palette lets the second player choose a color or enter a two-stone extension, after which the first player chooses a color. If an opening placement completes a line, the rules remember the first winning color until the players choose colors and the winning seat is known. [RIF Gomoku rules, Articles 1–3](https://gomoku.renju.net/gomokurules/) · [Freestyle and standard Gomoku rules](https://shixilin.com/games/lianzhu/en/rules)

### AI search and training

KataGo uses one policy slot per board intersection plus pass. Goes uses one slot per stone kind and vertex plus pass. Boards retains a policy slot per vertex and handles color through a separate selection when needed. A 19×19 board has 7,775,940 distinct unordered triples before legality checks. Selecting the next vertex uses 361 slots. Computing the mask still requires a ruleset-specific continuation check. [KataGo policy indexing](https://github.com/lightvector/KataGo/blob/d91ea855110dae533f0aada947b2b7d78cc8a4e1/cpp/neuralnet/nninputs.h) · [Goes policy head](https://github.com/PratherConid/Goes/blob/515d8d00ff6efa280737ee9cd841b2baeb34ecd7/ai/Readme.md#policy-head-and-action-space)

The policy predicts the next legal action at each prefix. The probability of a particular action sequence is the product of its conditional action probabilities. For `select(e2) → select(e4) → finish`, choosing e2 narrows the destinations while the position and actor stay fixed. When Finish is the only action, take it without another network evaluation. In Quantum Go, Finish can compete with selecting another site. Keep both choices in the policy. The rules supply the next actor, chance state or result after the decision.

Self-play allocates one visit budget to a complete decision. The [target builder](#deriving-targets) retains a conditional policy for each genuine choice along the played path and one shared set of value labels. [KataGo self-play settings](https://github.com/lightvector/KataGo/blob/d91ea855110dae533f0aada947b2b7d78cc8a4e1/cpp/configs/training/selfplay1.cfg#L60) · [Policy target adjustment](https://github.com/lightvector/KataGo/blob/d91ea855110dae533f0aada947b2b7d78cc8a4e1/cpp/search/searchresults.cpp#L139)

