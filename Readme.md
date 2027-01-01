# Boards

Boards is a platform for graph-based board games. Play locally or online, explore variations, and [play against an AI or analyze a position](#play-and-analyze-with-ai) in any game. The browser, server, terminal and search engine share the same Rust rules.

**Pre-production.** Backward compatibility with earlier Boards versions is optional during development. Edits may change APIs, network protocols, database schemas, and saved-game formats. [Open issues](Issues.md)

**Code quality.** Keep code readable and interfaces explicit. Give each decision one owner and a deterministic rule. Use explicit inputs for identity, compatibility and availability. Never guess from samples or trial runs. When a module declares what it supports, use that contract consistently across callers. Avoid hidden requirements and special cases based on an implementation's name or ID. [Code quality guidelines](Architecture.md#repository-layout-and-interfaces)

## Run Boards

Install Node.js 24 or newer and stable Rust with Cargo, rustup and your platform's native linker. The server and CLI load a native Rust addon. The browser loads the same rules and Cleg compiler compiled to WebAssembly.

Set up the WebAssembly tools once. The CLI version must match `wasm-bindgen` in [Cargo.lock](Cargo.lock).

```sh
rustup target add wasm32-unknown-unknown
cargo install wasm-bindgen-cli --version 0.2.130 --locked
```

Then run these commands from the repository.

```sh
npm ci
npm test
npm start
```

In Windows PowerShell, use `npm.cmd` if the shell blocks `npm.ps1`. The build uses `.rust/cargo` for the Cargo cache and recognizes an optional project-local rustup installation under `.rust/cargo/bin` and `.rust/rustup`. By default, npm runs Rust tests under `target/tests/` so the editor can keep using `target/debug/`. Keep build outputs, including any `CARGO_TARGET_DIR` override, inside Boards.

When changing the [Rust game views](Architecture.md#game-and-move-input-apis), run `npm run generate:views` to refresh the TypeScript types. `npm test` checks that they match.

Open `http://127.0.0.1:4173`. The site opens a local Chess game. Use **New game** to choose a ruleset and board, or **Connect** to register or log in. Local games live in the current tab until you reload or close it. Use **More → Export game** to keep a JSON copy, then **Import game or board** to reopen it.

For online play, connect to the same Boards server. You can sign in as different players in two tabs or windows of one browser. If a copied tab opens with the first player's account, choose **Switch account** to sign in as the second player there. Click **Connect** or your username to enter a server URL, match link, or match ID.

- **Set up a room.** Choose **Online** in **New game**. Set each seat to **Me**, **Open**, **Invite**, or **AI**. Repeat a username to offer several seats together. Choose no seats for yourself to host as a spectator. For a private game, turn off listing and invite the other players by username. You can change invitations in the **Game** tab under **Control** while waiting.
- **Answer a request.** The number after your username counts games with pending requests or updates. In the left sidebar, open **Online → Games** and select the invitation, rewind request or draw offer. The **Game** tab opens with the details and **Accept** and **Decline** together. For invitations you can see the host and offered seats before joining.
- **Play several seats.** Accept once to take every seat reserved for you. If the host enabled random assignment, the server shuffles the seats when everyone joins. When you control multiple active seats, **Resign** asks which one to give up.
- **Track games.** Under **Online** in the Games sidebar, **Games** lists waiting rooms and games in progress. Choose **Follow game** in the **Game** tab under **Control** of a listed match to receive updates as a spectator. When a game ends, it leaves the list. You can keep reviewing the open board or use **Archive** to reopen finished games you played, hosted, or followed.
- **Read chat.** Each local game keeps a conversation for the life of the tab. The server saves online conversations with their games. Open **Chat** and choose **Load earlier messages** to read older pages.

While reviewing an earlier position in a local game, make a move to explore a branch. Seated players can also branch from earlier positions in a finished online game. The single triangles step through positions. The double triangles jump 10 plies along the displayed branch, stopping at its start or end. The triangles with bars go directly to either end. Use **Live** to return to the live position. Open **More** and choose **Play from this position locally** to copy the tree and continue from the viewed node in an untimed local game.

**History** shows the selected line newest first, with up to 25 rows per page. Alternatives share a row. Use the page buttons above the tree to browse newer or older positions without changing the board. Select a position to review it. The board's navigation controls bring the selected row into view.

**Switching games** keeps each game's reviewed line, camera, zoom, view lock, projection, display preferences and unsent chat text in this tab. A game left at **Live** follows new moves. A game left in review stays at that position, even if it has since moved to **Archive**. Changing games clears an unfinished move. Switching accounts clears online view settings and chat drafts. Reloading the page clears this temporary state.

Playing the same move again reuses its branch. If the move involves chance, such as a random group resolution in Quantum Go, the game draws again. The tree branches at the first new outcome. To revisit a particular result without drawing again, select it in **History**.

### Play and analyze with AI

In **New game → Players**, choose **AI** for any seat. MCTS defaults to **96 visits per action**. For example, in Sabotago it searches 96 visits for a site, then another 96 for the color if both colors are legal. Forced selections take no visits. Increasing the budget takes longer. In timed play all choices in one move share a clock deadline. Every game includes an evaluator that runs without Python or a model download.

- **Algorithm** offers **MCTS** (Monte Carlo tree search) and **Random** in every game. Go also offers **Random no-eye-fill**. The server adds [**GTP Engines**](#using-gtp-engines) for Go and [**UCI Engines**](#using-uci-engines) for Chess. MCTS is the default and has its own evaluator and temperature settings.
- **MCTS evaluator.** Choose separately for each AI seat and for manual play and analysis. See [Built-in evaluators](#built-in-evaluators) for the names and command IDs. Go and Othello also offer **Neural network**. Select a compatible model under **Checkpoint**.
- **Random** uses the game’s own sampler to complete a legal move, respecting any selections you’ve already made. In Go it chooses a placement whenever possible. In Chess it draws uniformly from complete legal board moves, including each promotion choice. It only considers a draw claim if you select that command first.
- **Random no-eye-fill** (Go only) draws uniformly from legal placements that leave the acting seat’s single-point eyes empty. An eye is an empty point whose neighbors all belong to one connected group of a color that scores for that seat. The connecting stones can be anywhere on the board. If only eyes remain, the AI passes unless the rules require a placement.
- **Sample move** previews a random choice. **Play AI move** draws again. Neither random player uses search visits, temperature, or cached results.
- **Run AI on.** Choose **Browser** (the default) or **Server** for each local AI seat and separately for analysis and manual AI moves. Browser search works offline once the worker and any required inference runtime have loaded. Server search sends the game configuration, events on the selected branch and current selections to the Boards server. Server MCTS supports up to 512 visits per action. Sign in when connecting from another device. Online AI seats always run on the server.
- **Local games.** Set both sides to AI to watch them play. **Pause AI** lets you make their moves, and **Resume AI** returns control to them. In the active game, AI players reply on the live line and on side branches. Play an alternative move or visit an unfinished branch tip to continue there. Browsing earlier moves lets you inspect recorded replies. Side branches leave the live position unchanged. In Quantum Go’s retry mode an automated player passes after three failed placements on the same turn. Human players can keep retrying. Use **AI → Local AI settings** to change seats or budgets during play, including in an imported game. These settings stay in the tab and are left out of game exports.
- **Online games.** The server plays its own seats even if the creator disconnects. Leave at least one seat for a person. Online seats can use the checkpoints installed on the server. Human players decide rewind votes. The usual clocks and online game availability apply. Quantum Go remains local only.
- **MCTS review.** Select a position in **History** and choose **AI → Position analysis → Analyze**. The table ranks the next legal actions by visits, with a verified immediate win first. **Prior** gives the starting probability and **Value** ranges from −1 to +1. Select part of a move to analyze the next choice. **Suggested line** previews up to eight searched actions and stops before any random outcome.
- **Go and Quantum Go scores.** Each seat’s [value](training/Readme.md#game-utility) combines its rank against every opponent with a bounded score term. The **Score** column shows the moving seat’s average points across the positions evaluated for each action. At unfinished positions, built-in heuristics assess the board as it stands. A Go neural network predicts final points. At scored endings, both use the actual totals.
- **PUCT settings.** Each MCTS player and position analysis have independent controls. **Flat** (the default on this branch) compares consecutive choices by the same seat together, such as the site and color in Sabotago. **Sequential** compares one action at a time. Both start a fresh search for each choice. Set **Log growth coefficient** to 0 for constant exploration or clear a numeric field to restore its default. See the [parameter guide](training/Readme.md#puct-settings).
- **Cached results.** Return to the same position and selections with the same search settings to see the previous analysis immediately. Temperature only affects play. **Analyze again** requests more visits. The browser keeps a limited number of reports in memory, separately by game, host and model. Playing always starts a fresh search at each choice.
- **Temperature.** Zero chooses the top action at each step. At one, each action’s chance is proportional to its visits. Higher values spread the chances more evenly. A verified immediate win and the Quantum Go retry fallback take priority.
- **Play AI moves.** Set **Moves to play** under **AI → Position analysis** and press **Play AI move**. The count refers to complete player moves. Automatic passes and chance events do not use it up. Starting in review keeps the entire run on a variation even if it reaches the live node. Multi-move runs pause assigned local AI seats. Stop with **Stop AI moves**, Escape or `cancel`. Navigating away also stops the run. A live online move is a real submission, and the run stops at another player's turn.
- **Go and Quantum Go.** Enable **Show estimated ownership** after analyzing. A square on an empty site means one stone color occupied or surrounded it in a majority of the sampled positions. The square grows with agreement. Pending Quantum Go resolutions are excluded. This is a search estimate and has no effect on scoring.

The browser command bar and terminal share these commands. MCTS and the random algorithms can continue a partial move. Finish or cancel the selection first for GTP and UCI. A visit count applies per action for MCTS and per move for GTP engines with a **Visits per move** setting. Repeated analysis of the same position and draft can add visits. Playing a move starts a new search.

| Command | Example |
| --- | --- |
| `analyze [visits]` | After `play e2`, `analyze 200` evaluates continuations from e2. |
| `ai [visits] [moves]` | `ai 200 5` plays up to five moves with 200 visits per MCTS action. |
| `em [moves]` | `em 5` plays up to five moves using the current algorithm and settings. |
| `temp value` | `temp 0.5` changes the temperature for manual MCTS moves. Each automated seat has its own setting. |

### Built-in evaluators

MCTS defaults to the game's first built-in evaluator, regardless of how many models are installed. In Go, **Score and atari** is the default. To try **Liberties and pressure**, choose it under **MCTS → Evaluator** or enter `model liberties` in the terminal. Use `model list` to see the choices. The [native runner](training/Readme.md) accepts the same IDs.

| Game | Evaluator | ID | What it considers |
| --- | --- | --- | --- |
| Amazons | Territory by distance | `territory-distance` | Which side is closer to each empty point and which areas only one side can reach. |
| Checkers | Material and advancement | `material-advancement` | Piece values and progress toward promotion. |
| Chess | Positional | `positional` | Scores material, activity, mobility, control, defended pieces and safety around the king or general on any board. Counts immediate material gains in full. MCTS explores recaptures. |
| Chess | Material only | `material` | The difference in total piece value. |
| Dots and Boxes | Shape completion | `shape-completion` | Claimed shapes, edges that complete a shape and edges that leave one side missing. |
| Go | Score and atari | `score-atari` | The configured score, open neighbors and groups with one liberty. |
| Go | Liberties and pressure | `liberties` | Group survival, captures, escapes, connections and access to open space on any graph. Discourages self-atari, filling likely eyes and repeating simple-ko cycles. |
| Gomoku | Line threats | `line-threats` | Potential line lengths, immediate wins and blocks. |
| Hex | Connection distance | `connection-distance` | How many empty cells each side needs to connect its borders. |
| Othello | Position and mobility | `position-mobility` | Square weights, legal move counts and disc counts weighted by game phase. |
| Othello | Mobility | `mobility` | The difference in legal move counts. |
| Othello | Corner control | `corners` | Occupied corners and chances to claim one. |
| Quantum Go | Area and open space | `area-space` | Area score, open neighbors and failed placement retries. |

In the terminal, use `algorithm list` to see the algorithms for the current game. Choose `algorithm random`, `algorithm random-no-eye-fill` (Go only), or `algorithm mcts`. Choosing an evaluator with `model` also selects MCTS. Use `analyze` to preview a move and `ai` to play one.

### Go score center

For Go and Quantum Go, open **Score center** in the MCTS settings and check **Use score center**. This makes part of the score preference sensitive to gains and losses around the lead estimated at the start of the search. Uncheck it to measure all margins from zero. Raw points, game scoring and winners stay the same. See [score center settings](training/Readme.md#score-center) for the three controls.

### Using a neural model

Go and Othello can play with a self-contained `.onnx` file exported by [Boards training](training/Readme.md). The application loads its inference runtime on the first neural search. Ordinary games and built-in evaluators do not download it. No trained model ships in Git.

- Browser inference uses WebAssembly by default. To try WebGPU, open Boards with `?inference=webgpu` at the end of its URL. It falls back to WebAssembly on unsupported devices.
- In the **Games** panel, choose **Import AI resources → Import browser networks**. Select one or more Boards `.onnx` files, including files for different games. Each import adds new networks and skips duplicates. They are available to local AI seats and position analysis, including review of online matches. They stay in memory until you reload or close the tab. Boards excludes them from game exports and requests to the server.
- **Go** models list Cleg programs and specify which rules, komi, limits and initial stones they accept. The [graph and standard CNN starters](training/Readme.md#first-run) support rectangles with each side from 7 through 13. The [mixed CNN](training/Readme.md#mixed-go-rulesets) supports plain rectangles and Nice Drop boards with each side from 9 through 15. All three accept [five scoring rules](training/Readme.md#go-scoring-and-capture-inputs) for two seats, each with all six combinations of ko and suicide settings. Each seat’s komi can range from 0 to 10 inclusive. **Othello** models can restrict width and height independently or admit only specific rectangles. See [game configuration matchers](training/Readme.md#game-configuration-matchers).
- Both games always offer **Neural network** under **MCTS → Evaluator**. **Checkpoint** lists matches on the selected host. A single match is selected for a new choice. If several match or a previous file is missing, choose one. If none match, load a compatible file or choose a different evaluator. The short code beside each name identifies the file contents.
- The list stays the same across seeds. When used, the model must fit the actual board. A **graph network** uses exact adjacency. Every Go model has a [vertex bound](training/Readme.md#go-vertex-bound). A **CNN** also requires a distinct [grid cell](training/Readme.md#size-a-grid) for each vertex. Boards reports an error if the selected model cannot represent that board.
- For **server and terminal** play, put `.onnx` files directly in `models/` or any of its subfolders and restart the process. Boards reads the game from each file's metadata. Git ignores `models/`. Set `BOARDS_MODEL_DIR` to change the scan root. In the terminal, use `model list`, `model neural=trial`, `model path.onnx` or `model default`. For duplicate names, `model list` gives the full content ID to use in place of the name.
- **Online seats** select a server model by its full content ID. A restart with that file missing or changed shows the temporary built-in evaluator. The server retains the requested ID and records turns played by the substitute. Restoring the original file restores the selection on restart.

The ONNX metadata field `boards` contains the model specification. Each model carries its game-specific `gameConfigMatcher`. Training exports also include `boards.training` with the source and sampling history. [Read the metadata](training/Readme.md#model-metadata)

### Server GPU inference

The server uses WebAssembly on the CPU by default. To run Boards ONNX models on an NVIDIA GPU, use a separate Python environment with [ONNX Runtime GPU and compatible CUDA libraries](https://onnxruntime.ai/docs/execution-providers/CUDA-ExecutionProvider.html). The following PowerShell setup uses Python 3.12 or newer and a CUDA 13 compatible driver. Run the installation once from the repository root.

```powershell
python -m venv .rust/server-venv
& .\.rust\server-venv\Scripts\python.exe -m pip install --no-cache-dir "onnxruntime-gpu[cuda,cudnn]==1.32.0"
```

Start the server from the same directory.

```powershell
$env:BOARDS_AI_DEVICE = "cuda:0"
$env:BOARDS_AI_PYTHON = (Resolve-Path .\.rust\server-venv\Scripts\python.exe).Path
npm.cmd start
```

Choose **Server** under **Run AI on** for local seats or analysis. Online AI seats already use the server. With native inference enabled, Boards starts one Python process in the background when the HTTP server starts listening. It initializes ONNX Runtime once and loads checkpoints on demand. Play and analysis can run concurrently and share up to two loaded models.

The console reports when the inference process is ready and confirms each model after it loads on the requested device. A search started during initialization waits for it to finish. Before a timed game, run a server analysis with the same checkpoint to warm up that model.

`cuda` selects the first visible GPU. Use `cuda:N` for another device or `cpu` for native CPU inference with Python ONNX Runtime. The interpreter defaults to `python`. An unavailable GPU produces an error on the first neural request. To return to WebAssembly, unset `BOARDS_AI_DEVICE` and restart. Browser and terminal inference are independent of this setting.

### Installing an engine

Put each trusted executable and its auxiliary files in a subfolder of `external_engines/`. Create `engine.json` there and restart the Boards server. Discovery reads files without starting engines. The first request starts the executable. Check the server console for skipped installations or engine errors. See the examples for [Stockfish](#using-uci-engines), [GNU Go](#using-gnu-go) and [KataGo](#using-katago).

- Give each installation a stable ID unique within its game and protocol. `args` is an optional array of command-line arguments. Each entry is one argument, including paths that contain spaces. The executable and optional `config` paths start in the installation folder. Use `{config}` in an argument to pass the resolved path.
- If users select a network, declare `models.directory` relative to `external_engines/` and list its file extensions. Boards scans subfolders, identifies files by content and substitutes the selected path for `{model}`. Multiple installations can share a directory. Keep Boards' ONNX checkpoints in `models/`.
- Use ordinary files and directories without links or `..`. On Linux and macOS, grant the executable permission to run. Disable resignation and pondering and keep all output and cache paths inside Boards. Git ignores `external_engines/`.

If an engine fails, local play pauses and review reports the error. For an online AI seat the server tries the game's built-in search for that turn, records the fallback and keeps the selected engine for future turns. An unavailable or incompatible installation after a restart also shows a temporary substitute.

### Using GTP engines

For Go, select **Run AI on → Server**, then **Algorithm → GTP Engines**. Choose an **Engine**. Boards shows the controls supported by that installation, such as **Model**, **Visits per move** (1–512) or [GNU Go's level and Monte Carlo options](#using-gnu-go). The same settings work for local seats, online AI seats and the AI tab. Finish or cancel any partial selection before asking the engine.

- **Analyze** reviews the displayed position without playing. Estimates are for the player to move. A positive lead means that player is ahead by the indicated number of points. Expand **Move estimates** for priors and score spread, or **Suggested lines** for continuations. **Show estimated ownership** marks empty intersections with the predicted owner's color. A very short search can return just a move.
- **Live analysis updates** streams estimates during review when available. Use **Stop** to interrupt the search. Boards stops at the first update reaching the visit target or time allowance, so the final count can exceed the target.
- **Suggest move** appears for installations with move selection only. **Play AI move** always asks the engine for a fresh choice. The tab keeps completed evaluations for review at the same node with the same settings. They stay out of the database and game exports.

Use a rectangular grid of orthogonal edges, at least two rows and columns, with two alternating players, one color each, ordinary captures, voluntary passes and no placement or ply limits. The resolved Cleg graph determines eligibility. Select an engine to see any further restrictions for your position. The scoring weights must exactly match the convention declared by the engine.

#### GTP capabilities

Here is a complete example for a GTP v2 engine configured for situational superko, area scoring and no suicide. It plays on three square sizes and has no selectable network or search budget.

```json
{
  "id": "plain",
  "name": "Plain Go",
  "protocol": "gtp",
  "executable": "plain.exe",
  "capabilities": {
    "gtp_list_commands": ["protocol_version", "boardsize", "clear_board", "komi", "play", "genmove"],
    "rules": { "ko": ["situational"], "scoring": "area", "suicide": false },
    "board_sizes": [9, 13, 19]
  }
}
```

- List the five replay commands above and at least one supported move command. A full `list_commands` array also works. Boards ignores unrecognized commands. `rectangular_boardsize` adds non-square boards. `set_position` allows setup stones when every group has a liberty.
- Declare the actual scoring rule, suicide setting and ko rules. A fixed configuration needs exactly one ko rule. The supported `kata-set-rules` extension allows switching ko with area scoring and suicide disabled. Optional `board_sizes` lists side lengths or gives an inclusive range. Optional `komi` limits the second seat's komi minus the first seat's, with an optional step.
- Declare writable `kata-set-param` settings in `kata_set_params`. Only `maxVisits` enables a visit control. `maxTime` lets Boards send the remaining time. List only measurements the engine can return under `evaluation`. The [protocol design](Architecture.md#external-engines) describes how Boards selects commands.

#### Using GNU Go

For GNU Go 3.8, put the executable in `external_engines/gnugo/` and use the following `engine.json` alongside it. Adjust the executable name for your system. The arguments select GTP v2, match Boards' default Go rules and ask GNU Go to capture dead stones before passing.

```json
{
  "id": "gnugo",
  "name": "GNU Go",
  "protocol": "gtp",
  "executable": "gnugo.exe",
  "args": [
    "--mode", "gtp", "--gtp-version", "2",
    "--chinese-rules", "--situational-superko", "--forbid-suicide",
    "--never-resign", "--capture-all-dead"
  ],
  "capabilities": {
    "gtp_list_commands": ["protocol_version", "boardsize", "clear_board", "komi", "play", "genmove"],
    "gnu-go-level": true,
    "gnu-go-monte-carlo": true,
    "gnu-go-mc-games-per-level": true,
    "rules": { "ko": ["situational"], "scoring": "area", "suicide": false },
    "board_sizes": { "min": 2, "max": 19 }
  }
}
```

| Control | Capability | Behavior |
| --- | --- | --- |
| **Level** | `gnu-go-level` | Integer from 0 to 10, initially 10. Lower levels generally play faster. |
| **Monte Carlo** | `gnu-go-monte-carlo` | Off by default. Enable it on square boards up to 9×9. |
| **Monte Carlo per Level** | `gnu-go-mc-games-per-level` | Requires the Monte Carlo capability and appears when checked. Boards accepts 1 to 100,000 simulations per level, initially 8,000. |

GNU Go multiplies the per-level budget by the level, counting level 0 as 1. For example, level 3 with 500 games per level gives a budget of 1,500 simulations. Boards caps the budget because GNU Go allocates the search tree up front. Leave the corresponding [GNU Go flags](https://www.chiark.greenend.org.uk/doc/gnugo/html/gnugo_3.html) out of `args` when exposing these controls. Boards adds them at launch.

#### Using KataGo

Download a [KataGo release](https://github.com/lightvector/KataGo/releases) for your system and a [network file](https://katagotraining.org/networks/). A Windows CPU installation can use this layout under the Boards root.

```text
external_engines/
  katago-cpu/
    engine.json
    katago.exe
    default_gtp.cfg
    … DLLs from the release …
  katago_models/
    example.bin.gz
```

Use this `external_engines/katago-cpu/engine.json` for a build supporting sides up to 19. Adjust filenames, size limits and commands to match your build. Keep thread count and GPU selection in the GTP config. The launch arguments below keep output local and request estimates from the acting player's perspective.

```json
{
  "id": "katago-cpu",
  "name": "KataGo CPU",
  "protocol": "gtp",
  "executable": "katago.exe",
  "args": [
    "gtp", "-model", "{model}", "-config", "{config}",
    "-override-config", "homeDataDir=.,logDir=,logDirDated=,logFile=,openclTunerFile=,autoAvoidRepeatDir=,logAllGTPCommunication=false,logSearchInfo=false,allowResignation=false,ponderingEnabled=false,ignoreGTPAndForceKomi=,reportAnalysisWinratesAs=SIDETOMOVE"
  ],
  "config": "default_gtp.cfg",
  "models": { "directory": "katago_models", "extensions": [".bin.gz", ".bin", ".txt.gz", ".txt"] },
  "capabilities": {
    "gtp_list_commands": [
      "protocol_version", "boardsize", "rectangular_boardsize", "clear_board", "komi", "set_position", "play",
      "kata-set-rules", "kata-set-param", "genmove", "kata-genmove_analyze", "kata-search_analyze", "kata-analyze"
    ],
    "kata_set_params": ["maxVisits", "maxTime"],
    "rules": { "ko": ["simple", "positional", "situational"], "scoring": "area", "suicide": false },
    "board_sizes": { "min": 2, "max": 19 },
    "komi": { "min": -400, "max": 400, "step": 0.5 },
    "evaluation": ["visits", "winrate", "scoreLead", "scoreStdev", "prior", "pv", "ownership"]
  }
}
```

### Using UCI engines

In **Chess**, select **Run AI on → Server → Algorithm → UCI Engines**, then choose an **Engine**. This works in **New game → Players**, for online AI seats and in the **AI** tab. Finish or cancel any partial selection before requesting a move.

Use standard 8×8 chess with **Check Attack on King** enabled. Shuffled starts and custom positions using ordinary pieces and rules work too. A Chess960 record needs an engine with `UCI_Chess960` enabled in its manifest. Xiangqi, custom move definitions and other geometries are unsupported. Boards adjudicates your draw limits. An engine can still base its search on standard draw rules.

- **Search limit** defaults to 1,000 milliseconds per move. You can choose time, depth in plies or a number of search nodes. Boards also sends a time allowance of at most 60 seconds, reduced when the match clock requires it.
- **Skill Level** controls playing strength when the engine supports it. **Analysis lines** asks for multiple candidate moves through `MultiPV`. The example below exposes levels 0–20 and 1–10 lines.
- **Analyze** shows estimates for the player to move, including scores in pawn units or moves to mate. **Suggested lines** shows the continuations in UCI coordinates. **Live analysis updates** streams estimates until the search finishes or you click **Stop**. **Play AI move** requests a fresh move. A reduced skill level can produce a move outside the highest-ranked lines.

For example, place the executable from the [Stockfish 19 release](https://github.com/official-stockfish/Stockfish/releases/tag/sf_19) in `external_engines/stockfish/` and use the following `engine.json` alongside it. Adjust the executable name to match your download. This build includes its network.

```json
{
  "id": "stockfish",
  "name": "Stockfish 19",
  "protocol": "uci",
  "executable": "stockfish-windows-x86-64-universal.exe",
  "capabilities": {
    "fen_limits": { "max_halfmove_clock": 32767, "max_fullmove_number": 100000, "standard_material": true },
    "uci_options": {
      "UCI_Chess960": true,
      "Skill Level": { "min": 0, "max": 20, "default": 20 },
      "MultiPV": { "min": 1, "max": 10, "default": 1 }
    },
    "evaluation": ["score", "depth", "nodes", "pv"]
  }
}
```

For a basic UCI engine that only suggests and plays moves, omit `capabilities`. Declare only the options and evaluation fields your engine supports. Boards checks option types and ranges when the engine starts. The optional `fen_limits` above match the [Stockfish 19 position reader](https://github.com/official-stockfish/Stockfish/blob/sf_19/src/position.cpp#L249-L263). It limits [starting counters](https://github.com/official-stockfish/Stockfish/blob/sf_19/src/position.cpp#L383-L391) and requires enough missing pawns to account for extra pieces. See [Installing an engine](#installing-an-engine) for common settings.

### Training an AI

Use the Rust command `boards-ai train` with a Python environment containing PyTorch. Follow the [training guide](training/Readme.md#first-run) to train a Go graph network, a [2D or 3D Go CNN](training/Readme.md#convolutional-go) or an Othello network. Fresh runs start with MCTS using uniform legal priors and neutral values. [Self-play](training/Readme.md#choose-the-self-play-teacher) keeps games running across iterations. Only completed games enter training. Training begins when the cumulative training rows reach [`--min-rows`](training/Readme.md#choose-the-self-play-teacher) (default 2,048). This also sets the starting size of the replay window. After the first update, self-play uses the latest trained network by default. See [sampling and validation](training/Readme.md#sampling-and-validation).

Each fresh self-play source uses one [game configuration generator](training/Readme.md#game-configuration-generators). All nine games support choices at individual fields and at groups of related fields. For example, [Go](training/go.json) can vary an individual scoring coefficient, a row of capture weights, or a whole table of rules. [Othello](training/Readme.md#othello-dimensions) can draw each side independently or choose a complete rectangle. Neural training is available for Go and Othello. The [model matcher](training/Readme.md#game-configuration-matchers) specifies which setups a network accepts.

Go graph networks and CNNs always receive the current board, each seat’s komi, the ko rule and whether suicide is allowed. Two [optional masks](training/Readme.md#go-scoring-and-capture-inputs) select individual scoring weights and cumulative capture counts. The Go starters use three scoring coefficients and all four capture counts. Add [`--past-occu 8`](training/Readme.md#go-occupancy-history) for eight previous boards or [`--past-action 8`](training/Readme.md#go-action-history) for eight serialized actions, including every Finish. You can combine the options. Each model carries its own history depths. The [`go-graph-v13` encoder](Architecture.md#go-observations-and-history) can distinguish unlimited play from a finite placement budget of zero. Both games use [`boards-model-v7`](Architecture.md#the-inference-contract) exports.

Go and Othello predict the chances of finishing ahead, tied or behind for each pair of seats in fixed order. Solo Go has no pairs and skips those outputs. By default, new runs predict [the final result and three search horizons](training/Readme.md#how-training-examples-are-formed) separately. The [auxiliary targets](training/Readme.md#auxiliary-targets) include board occupancy 8 and 32 plies ahead. By default, Go reports the mean of each seat’s [final point distribution](training/Readme.md#score-distribution), including komi and captures under the configured scoring rule. A positive `training.scalarScoreWeight` enables direct regression for those point estimates. Each seat can also learn temporal scores and uncertainty. With at least two seats, Go search combines the outcome probabilities with the expected bounded value of each [score margin distribution](training/Readme.md#score-distribution). The direct [utility prediction](training/Readme.md#game-utility) is an optional training target. The model stores the objective used in training.

See [self-play exploration](training/Readme.md#self-play-exploration) for root noise, forced visits and temperature settings. The trainer keeps [model exports](training/Readme.md#saving-models) every 8 iterations and at the final iteration by default. Use `--saves-every N` to change the interval.

The [native runner](training/Readme.md#run-the-native-tools-directly) supports self-play and replay for all nine games and can start from a saved variation. The interactive `s` command below plays moves in the current game and does not train a model.

### Random self-play

Enter `s` in the browser command bar or terminal to start **random self-play** from the position you’re viewing in a local game. Starting at **Live** advances the match. Starting at an earlier position or on a variation leaves the live position unchanged, even if the run follows existing moves back to it. You can explore a playable position after the live game has ended.

Start self-play on a **human seat’s turn**. It clears any unfinished selection and plays random moves for human seats. Each AI seat uses its assigned evaluator. Random play resumes automatically at the next human turn. If an AI is paused, the run waits at its turn until you click **Resume AI**.

To stop a run, enter `s` again, click **Stop self-play** or press Escape in the browser. Stopping during an AI search also pauses the AI. Navigating to another position or switching games ends the run. The board updates while play runs and the history panel catches up when it stops. Go passes only when no placement is available for a random human move, so games can run for a long time. Set `maxPlies` in the Go rules for a fixed upper bound.

### Games and rule options

Open **Cleg reference** below **Command reference** in **Games**, or beside **Board Constructor** while editing a board. Both buttons open the same reference. Choose a section for signatures and examples you can paste into the Cleg program. **Back** and **Forward** retrace your visits, **Up** opens the parent section, and **Home** returns to the index. Close the reference with Escape or the close button to resume editing your draft.

The game picker includes Chess, generalized Go, Quantum Go, English checkers, international draughts, Othello, Gomoku, Hex, Dots and Boxes, and Amazons.

In **Chess**, choose a preset in **Board Constructor** or edit the Cleg program. Start with `rectB(8, 8);` for standard chess or `prod(lineB(8), regpolyB(8));` for a cylinder with adjacent outer files. Use `trihexB(5);` for Gliński’s 91-cell hexagon. The 5 is the radius, so each side has six cells. [Cylinder Chess reference](https://www.chessvariants.com/dictionary/cv-guide.pdf#page=9) · [Hexagonal Chess rules](https://www.chessvariants.com/books.dir/cecv/203212.pdf#page=2)

Choose a **Starting Position** and check the preview. If the opening does not fit or leaves the side that just moved in check, edit the position, change the board or try another shuffle. The side to move may already be checkmated. In that case the game opens with the result at ply zero.

- **Chess** is available on every board. White starts at the lowest ranks and Black at the highest. Include all vertices tied for eighth place at each end. Take the middle eight in ascending `(x1, x0, x2, …)` order for White and descending order for Black. Reverse Black’s piece order so both queens start on the d-file in standard chess. On a nine-file board White uses files a–h and Black uses b–i. Each empty vertex adjacent to just one side’s pieces gets a pawn of that color. Vertices touching both sides stay empty. On a 10×10 rectangle each player has ten pawns, including one beside each rook. The formation needs at least 16 vertices and the two sets of eight must not overlap.
  - Check **Randomized** to shuffle the eight non-pawns in the same order for both sides. Pawns and empty squares stay put. The shuffle is unrestricted on every board, including 8×8, and disables castling. Choose **Randomize again** for a new order.
- **Xiangqi** places the Chinese chess armies on the selected board. White moves first with the red pieces. Choose the **9×10** rectangle for the traditional position, or keep your current Cleg board. Changing the opening leaves the board style unchanged. Choose **Custom** afterward to edit the position and palace centers. For terminal play, run `npm run cli -- xiangqi`. Chess settings still govern the ending. Stalemate is a draw, and repetition uses the usual Chess thresholds. There are no tournament penalties for perpetual check or chase.
- **Custom** accepts six-field FEN on rectangles and cylinders. On an 8×8 rectangle, select **Use Chess960 castling** for a Chess960 position. To castle, select the king and then its rook. For hexagons and other graphs, enter `w` or `b` for the side to move, then a space-separated list of pieces with their vertex labels. White uses `K Q R B N P` and Black uses lowercase. Try `w KV1 RV2 PV5 kV9` on `lineB(9);` or `w Ka1 ka3 qd2` on `trihexB(5);`. Hexagonal files skip j.

In **Control → Game → Display preferences**, choose **Board style**. Rectangular grids default to **Chess** with alternating squares. **Xiangqi** places the pieces on intersections and draws the palace diagonals. The river interrupts the interior files between the two middle ranks. On boards with an odd number of ranks, both sides share the shaded middle rank.

**Graph** works on every board and is the only style on cylinders, hexagons and other nonrectangular boards. Pieces, legal move dots and selection rings face the camera. Switching styles preserves your selection and the rules of the game. For example, an 8×8 game in Graph style keeps its castling rights. Arbitrary graph variants such as `cublatB(4, 4, 4);` have no castling, initial double pawn advance or en passant.

White pawns move toward larger second coordinates (ranks) and Black pawns toward smaller ones. On rectangles, cylinders and hexagons, pawns advance along their file. On arbitrary graphs, a pawn may follow **any edge ahead** to an empty vertex, even when a straight step is available. Pawns can capture along a slanted edge ahead or one same-rank edge to the side of a straight step ahead.

A pawn promotes when it lands somewhere with no further forward step in the board geometry. On arbitrary graphs this means no edge leads to a higher rank for White or a lower rank for Black. An occupied vertex ahead still counts. On a one-dimensional board all vertices share a rank, so pawns have no moves by default. Rotating the view leaves these rules unchanged.

**Check Attack on King or General** is on by default. Each side needs exactly one King or General. A red glow behind the King or General shows check and remains visible at checkmate. Turning this setting off hides the glow and allows moves that expose the King or General to attack or castle through an attacked square. Capturing the opposing King or General then wins immediately.

In **Draw limits**, choose how many moves each player must make without a capture or pawn move. **Allow Draw Claim After** defaults to 50 and **Automatic draw after** defaults to 75. Enter a positive whole number for each. A player can also claim by declaring a move that would reach the claim limit. Any capture or pawn move resets the count. Checkmate takes precedence over an automatic draw. Repetition rules are independent of both settings.

In **Base Definitions**, expand **Default** to inspect the [board relations](public/chess_moves/base_definitions.dl). Add your own Datalog relations in **Additional definitions**. They run once per game and can use the board geometry and the default relations. The default definitions and the thirteen built-in piece programs under **Move Rules** are read-only.

To create a piece, choose **Add piece**. Give it a unique name starting with a letter and containing only letters A–Z, digits and underscores. Names are case-insensitive. Pick one unused letter as its symbol. Use uppercase for White and lowercase for Black in a **Custom** starting position, in either FEN or labeled positions. A custom piece appears as a disk bearing that letter. Its Datalog program must define `attacks(A,T)` and `pseudoLegalMove(A,T)`. See the [predicate reference](Architecture.md#chess-movement-rules).

The seven [Chinese chess pieces](https://www.wxf-xiangqi.org/images/wxf-rules/2018_World_XiangQi_Rules_English2018.pdf#page=12) can share the board with Western pieces. Boards uses the same symbols for all starting positions, including mixed armies. Uppercase moves first in the standard openings and appears in red on Chinese pieces. `R`, `K` and `P` always mean Rook, King and Pawn. The 9×10 Xiangqi opening uses this Boards FEN.

```text
theagaeht/9/1c5c1/s1s1s1s1s/9/9/S1S1S1S1S/1C5C1/9/THEAGAEHT w - - 0 1
```

| Piece | White / Black | Movement |
| --- | --- | --- |
| [General](public/chess_moves/general.dl) | `G` / `g` | Steps orthogonally within its palace. The two Generals cannot face each other along an open file while attack checking is on. |
| [Advisor](public/chess_moves/advisor.dl) | `A` / `a` | Steps along a palace diagonal through its center. |
| [Chariot](public/chess_moves/rook.dl) | `T` / `t` | Moves like a Rook and cannot castle. |
| [Soldier](public/chess_moves/soldier.dl) | `S` / `s` | Steps forward and, after crossing the river, can also step sideways. It never promotes. |
| [Cannon](public/chess_moves/cannon.dl) | `C` / `c` | Moves like a rook to an empty square. A capture must jump over exactly one piece of either color. |
| [Elephant](public/chess_moves/elephant.dl) | `E` / `e` | Moves two diagonal steps on its own half of the board. The intermediate square must be empty. |
| [Horse](public/chess_moves/horse.dl) | `H` / `h` | Reaches the same squares as a knight when the first square along the long axis of the move is empty. |

The river is halfway between the lowest and highest ranks. On a 9×10 board, White uses ranks 1–5 and Black uses 6–10. If any cells lie exactly on the midline, both sides can use them.

Xiangqi uses the same ordering as Chess, with nine back pieces per side. Each General takes the middle of its nine sites. Its palace center is the adjacent vertex that advances farthest in the second coordinate, increasing for White and decreasing for Black. Equal advances favor the same file. The opening needs two nonoverlapping sets of nine sites and a forward edge from each General. On 9×10 the centers are e2 and e9, so the palaces span files d–f and ranks 1–3 and 8–10. **Custom → Palace centers** accepts a pair of vertex labels to override the defaults.

Advisors use the nearest free palace diagonals when their usual places fall outside the palace. Cannons start two steps ahead of the Horses and Soldiers three steps ahead of alternating back pieces. If those sites are unavailable, Boards looks for the nearest free sites on each army’s side of the river. On cramped or uneven boards it omits matching pairs that cannot fit.

Use **Export game** to save games with Chinese chess pieces, custom rules or variations in Boards JSON. PGN export requires standard pieces, default movement programs and **Check Attack on King or General** enabled. Games with extra pieces or custom rules skip the usual material and forced-line draw tests.

With the default rules, standard Chess automatically recognizes common dead material, forced lines that eliminate mating possibilities, and sealed pawn walls. Players can use an agreed draw for other dead positions. [FIDE Laws of Chess](https://handbook.fide.com/chapter/E012023)

International draughts uses maximum captures and flying kings. Hex offers the swap opening rule and highlights the completed connection. [International draughts rules](https://www.fmjd.org/docs/Annex_1.pdf) · [Hex rules](https://webhomes.maths.ed.ac.uk/~csangwin/hex/index.html)

Othello and Checkers let you set board width and height independently. Othello starts with four discs near the center. Checkers offers **English checkers · 8×8** and **International draughts · 10×10** as presets. You can resize either preset and play with its rules. Checkers starts both sides with the same number of pieces and crowns on the far rank.

In Gomoku, set **Stones in a row to win** to a positive integer. The default is 5. Freestyle counts longer lines too. Exact length and Swap2 require exactly the chosen length. If a line wins during the Swap2 opening, the player who takes the first winning color wins when colors are chosen.

In Amazons, select a queen, its landing cell and the cell to block with an arrow. The preview moves the queen before you choose the arrow, so you can shoot back at the vacated cell. [Amazons rules](https://nestorgames.com/rulebooks/AMAZONS_EN.pdf)

Use **Board Constructor** to choose a Cleg preset or enter a program. The default is `rectB(10, 10);`. Amazons uses the same square, cylindrical, hexagonal and graph layouts as Chess.

- **Ordinary** places four queens per side on rectangles and cylinders. On each edge the distance from either corner is the number of cells along that edge divided by three, rounded down. For example, on an 8×11 board White starts on c1, f1, a4 and h4. Choose another opening if the queens overlap.
- **Randomized** scatters four queens per side on eight distinct cells. **Randomize again** draws a new placement.
- **Custom** accepts labeled positions on any board. Start with `w` or `b` for the side to move. Prefix each cell with `Q` for White, `q` for Black or `X` for a blocked cell. Include at least one queen per side. For example, use `w QV1 qV7 XV5` on `lineB(7);`.

Under **Move Rules (Datalog)**, edit **Base Definitions** to change board relations or **Queen** to change both movement and shooting. Only empty cells can be targets. A landing appears only if the queen has a legal shot from there. Boards JSON saves both programs and the previewed position.

Go includes multi-seat and multi-color presets and a **Board Constructor** with a board preview. Pick a Cleg preset or edit its program directly. Choose rules independently and configure seats, stone colors, scoring, limits, and turn order. Advanced rules are editable as JSON.

Choose **Rules preset** to load the rules and stone owners for the current board. Selecting a preset regenerates scoring with the currently selected method. The initial method is **Area**.

| Preset | How it plays |
| --- | --- |
| Go | The default. Seat 2 receives 7.5 komi. Uses situational superko. |
| Two-ply Go | Seats repeat 1, 2, 2, 1 (BWWB). Seat 1 plays once at the start and twice across each cycle boundary. |
| Alt Two-ply Go | Seats repeat 1, 1, 2, 2 (BBWW). Each seat plays twice in succession from the start. |
| Three-player Protected Go | Each color is protected on its own turn. Two players can fill the two eyes of a third player's group on successive turns. |
| Four-color Go | Seat 1 plays colors 1 and 3. Seat 2 plays colors 2 and 4. Each seat owns the colors it plays. |
| Four-color Two-ply Go | Seats repeat 1, 2, 2, 1 as colors cycle from 1 to 4. Seat 1 owns colors 1 and 4. Seat 2 owns colors 2 and 3. |
| Four-color Alt Two-ply Go | Seats repeat 1, 1, 2, 2 as colors cycle from 1 to 4. Seat 1 owns colors 1 and 2. Seat 2 owns colors 3 and 4. |
| Four-color Protected Go | Seat 1 plays colors 1 and 3, and seat 2 plays colors 2 and 4. Each color is protected on its own ply and the next, including color 4 on color 1's ply. |
| Free-color Go and Three-player Free-color Go | Every seat can place any color. Each seat owns its matching color. |
| Limited-color Go | Both seats can play either color. They share two placements of color 1 across the whole game. Color 2 is unlimited. |
| 3 Sabotago and 10 Sabotago | Each player may place the opponent's color up to 3 or 10 times per game. Their own color is unlimited. Ownership is independent of who placed the stone. |
| Asymmetric Friendly Go | On seat 1's turn, stones of color 1 count as liberties for adjacent groups of the other color. |
| Asymmetric Two-ply Go | Seats move in the repeating order 2, 1, 2. Seat 2 plays twice across the boundary between cycles. |
| Three-player Forced-pass Go | Each seat can pass only when it has no legal placement. |

For a setup based on the [Japanese rules](https://www.cs.cmu.edu/~wjh/go/rules/Japanese.html), choose **Go**, set **Ko rule** to **Simple ko**, set **Komi by seat** to `0, 6.5`, and generate **Territory** scoring. Each removed black stone gives White a point and vice versa, even if you enable self-capture. Boards scores the final position as played. It has no separate dead-stone agreement phase or special treatment of seki.

In **Rule settings**, set **Number of seats** just after **Ply limit**. **Turn schedule** uses seat numbers starting at 1. Changing the count keeps the same number of turns, so add turns as needed for new seats. For solo play, set the count to 1 and play every turn.

Open **Stone Colors → Generate scoring** to choose a scoring rule and check which seats own each color. A color can have several owners or none. Choose **Generate scoring rule** to replace the coefficients for every color. Changing the dropdown or checkboxes alone leaves manual edits intact. You can edit **Scoring and limits** under each color after generating.

| Scoring rule | Counts |
| --- | --- |
| Area | Territory and surviving stones |
| Territory | Territory and captures |
| Stone only | Surviving stones |
| Territory only | Territory |
| Capture only | Captures |

Each owner gets one full point per counted stone or territory intersection. An empty region counts as territory only when exactly one color borders it. For captures, a seat earns one point per removed stone of a color it does not own, including a neutral color. If the seat owns the color, all other seats split the point equally, including co-owners. In solo play such a removal awards no points.

Each column of **Scoring and limits** names the seat receiving points. You can use negative and fractional values. **Add color** starts the new color with no owners and zero weights. Added seats start with zero weights. Removing a seat drops its scoring rows, columns and ownership checks. Komi is added separately.

In **Advanced rules JSON**, `stones` lists hex colors starting with color 1. `scoring` is required and must contain one set of weights for each color in that order. Seat indices in `turns[].player` and the scoring arrays start at 0. For example, this entry for color 1 awards territory to Seat 1 and gives Seat 2 a point whenever a stone of color 1 is removed, including by Seat 1’s self-capture.

```json
{ "territory": [1, 0], "stones": [0, 0], "captures": [[0, 1], [0, 1]] }
```

Before selecting an intersection, look beside **to move** for the colors with at least one legal placement. After selecting an intersection, choose a color if more than one is legal there. In **Control → Game**, expand **Board** to read the saved Cleg program when available. Expand **Turn cycle** to see the full schedule with the current turn highlighted, including offered, protected and friendly colors.

Expand **Stone colors** to see who scores for each color, its scoring weights, how many of its stones each seat captured, and its current stone and territory counts. Placement counts show **used / limit** globally and by seat. A captured stone still counts as a placement. Setup stones and passes use no placements. The current scores, captures and counts follow the position you are reviewing. A seat has a color dot if exactly one color gives it positive stone or territory points.

In Go, Gomoku, and Quantum Go, open **Control → Game → Display preferences**. Set **Stone display** to **Billboard** (the default) for flat circles that always face you, or **Sphere** for shaded 3D stones. Unresolved Quantum Go groups keep their numbered disks in both modes. Each game remembers its selection in this tab until you reload.

Go and Quantum Go also offer **Center info**, initially **None**. Choose **Territory** to mark empty regions bordered by exactly one stone color. Gray-bordered squares show that color at the reviewed position, including during Quantum Go resolution. They take precedence over AI ownership estimates at those intersections.

**Quantum Go** supports two to four local players. Each seat plays its matching color number. The numbers on disks identify entangled groups. The Quantum Go rules in Boards are vaguely based on [André Ranchin’s *Quantum Go*](https://arxiv.org/abs/1603.04751). In **New game**, choose whether each group’s owner picks the surviving stone or the game picks one uniformly at random.

- **Choose a board.** Use the same **Board Constructor** as Go. Start with the default 9×9 grid, choose a Cleg preset, or enter a program such as `triB(5);` or `cublatB(3, 3, 3);`. Contact and liberties follow the graph edges, even when two vertices overlap on screen.
- **Choose allowed group sizes.** In **New game**, enter positive integers separated by commas. The default is `1, 2, 3`. For example, `1, 4` allows a single stone or a group of four. A group must fit the eligible empty intersections.
- **Place stones.** Select distinct empty intersections. Choose **Finish** at an allowed size or keep selecting. The move submits automatically when no larger allowed size fits. A single stone is ordinary from the start. It can force touching groups to resolve, but never needs a resolution choice itself. Larger placements form independent entangled groups. Matching numbers appear on disks that face you as you rotate the board. Resolved stones appear as spheres. Every stone occupies its intersection.
- **Touch autocollapse** is on by default. If the first selected intersection touches a relevant stone, the game immediately plays one ordinary stone there, even if `1` is absent from the size list. Any affected older groups still resolve. Once you start a group elsewhere, you cannot add a site that touches a relevant stone. Turn autocollapse off to allow contact at any selection and resolve groups after placement.
- **Resolve contact.** Contact along a board edge counts between separate placements, including ordinary stones. **Resolve on same-color contact** is on by default. Turn it off to count only contact with opponents. Stones placed together never trigger each other. In owner mode, click one highlighted stone to keep it and remove the others. Each group resolves only if contact remains when its turn comes.
  - **Opponents first** (default) starts with the next seat and proceeds around the table. The placing player resolves any affected older groups of their own, then the new group if it still needs resolution.
  - **Placing player first** starts with the new group if it needs resolution, then the player’s affected older groups, then the other seats in turn. In both orders, each player resolves older groups in placement order.
- **Settle the move.** After all choices, apply Go captures, then check suicide and situational superko. Under **On suicide or superko**, the default restores the board and counts a pass. You can instead keep the resolutions of earlier groups and pass, or choose **Restore the board and retry**. Retry undoes the entire attempt, including group resolutions, and lets the placing player move again. The attempt stays in the move tree without advancing the turn or counting a pass.
- **Score the board.** One full round of consecutive passes ends the game. Go area scoring counts every remaining stone and empty territory bordered only by its color. Unresolved stones count individually without a final choice. Seat 2 gets 4 komi in two-player games. Games with three or four players have no komi.

Dots and Boxes shares the **Board Constructor** and adds a **Shape Selector**. The default 5×5 grid has 16 claimable boxes. Select both endpoints to claim an edge. Use `(all tri)` on a triangular board such as `triB(5);`, or `(rpkn 5 (all quad))` to keep five randomly chosen quadrilaterals. Cleg quads are four-edge cycles with neither diagonal present. The preview reports the number of claimable shapes. [Dots and Boxes rules](https://mathworld.wolfram.com/DotsandBoxes.html) · [Cleg selector syntax](src/core/cleg/selectors/parse.rs)

Board sizes have no fixed upper bound in local or online games. For example, you can start 30×30 Hex by entering 30 for **Board width**. Openings still need enough space for their pieces. Very large games can run out of memory, exceed the Cleg or Datalog work budget, or exceed the 2 MiB online request limit. Online Go supports up to 12 seats and 16 colors.

All boards and setup previews use WebGL 2 and open with the camera directly overhead. **View → Reset** restores the starting angle, center, and zoom. In Go, Quantum Go, Gomoku, and Dots and Boxes, you can select unmarked intersections directly. Go marks hoshi with small spheres and centers stones on their vertices.

Drag to orbit, Shift+drag to pan, and scroll or pinch to zoom. On touchscreens, drag with two fingers to pan. In the **View** menu, **Lock board** toggles camera gestures for the current game. **Reset and Lock** restores the starting view and disables camera gestures. Each game starts unlocked and remembers its own lock setting in this tab until you reload. **Zoom in** and **Zoom out** work while the view is locked. Arrow keys move focus across the board, and Enter selects the focused point.

Choose **Focused** next to **Control** to hide the sidebars and secondary controls while keeping the board in the current browser window. The history arrows and ply count are centered in the left half of the toolbar, with move controls centered in the right half. On narrow screens, each group gets its own centered row. Use **Exit focused mode** (shortened to **Exit** on phones) or Escape to return to the workspace.

In a local game, use the history arrows or move tree to revisit a position. Play a different move there to start a variation. The live position stays unchanged. Choose **Live** to return to it.

For graph boards, open **Control → Game → Projection matrix** to change how board dimensions map to X, Y, and Z. Press Enter or leave a field to apply it. Up and Down nudge a coefficient by 0.05. **Reset matrix** restores the Goes defaults. The projection stays with the match in the current tab.

Choose a clock in **New game** for timed play. Online clocks start when all seats are filled and pause while a rewind vote is pending. An accepted rewind preserves time already spent. The host records timeouts in game history so they replay with the rest of the match. In Chess and draughts, use the **Game** tab under **Control** to offer or accept a draw online.

At the live position in an online game, **Rewind before your last move** proposes returning to just before the most recent move you played with any of your seats. To pick a different target, navigate to an earlier position on the live line and choose **Rewind to viewed position**. Each other account with an active seat votes once. Approval preserves the previous continuation in the game tree.

The default database is `data/boards.sqlite` under the repository root. Set `BOARDS_DATA` to another path inside Boards or to `:memory:` for a temporary database. The default listener is `127.0.0.1:4173`. Set `BOARDS_HOST` and `BOARDS_PORT` for a different listener.

To play across a local network, set `BOARDS_HOST=0.0.0.0` on the server and open its LAN address from both devices.

For a public deployment, serve Boards through an HTTPS reverse proxy and set `BOARDS_SECURE_COOKIES=1`. Preserve the incoming `Host` header and stream match updates without buffering.

For terminal play, run `npm run cli -- chess` or `npm run cli -- go 9`. Use `npm run cli -- gomoku 9 4` to play four in a row on a 9×9 board. Run `npm run cli -- record game.json` to open a saved game. Type `help` to see the commands.

For Quantum Go, the first argument accepts a Cleg program, a `.cleg` file path, or a square width. Try `npm run cli -- quantum-go "cublatB(3, 3, 3);"` or `npm run cli -- quantum-go public/board_presets/soccer_ball.cleg`. In `npm run cli -- quantum-go 9 random 3 keep mover-first 1,2,4 opponents-only`, the arguments after the board set resolution (`owner` or `random`), player count, failed placement rule (`restore`, `keep`, or `retry`), resolution order (`opponents-first` or `mover-first`), allowed group sizes, and contact rule (`all-colors` by default or `opponents-only`). Add `--no-touch-autocollapse` to disable immediate single-stone placement on contact.

Run `npm run test:browser -- /path/to/chromium` for a browser smoke test using a temporary local server. You can also set `BOARDS_CHROMIUM` to an executable path and run `npm run test:browser`. It covers WebGL camera controls and depth picking, Chess branches, keyboard command completion, mobile Go touch play, landscape command entry, and reconnect after a temporary server failure. Each scenario starts with a fresh browser profile and server. To run a subset, append one or more [scenario names](test/browser-smoke.mjs), as in `npm run test:browser -- /path/to/chromium mobile localHistory`.

### Exchange Chess and Go records

**Import game or board** and the terminal `record` command accept one PGN or Go SGF game per file. PGN imports Chess and Chess960 moves, including FEN starts and nested variations. Go SGF imports rectangular boards, root setup stones, komi, passes, and variations. SGF coordinates support up to 52 points per side. Use Boards JSON for larger boards. Both import the declared main-line result. Comments and board markup are omitted. [PGN specification](https://www.saremba.de/chessgml/standards/pgn/pgn-complete.htm) · [SGF specification](https://www.red-bean.com/sgf/sgf4.html) · [Go SGF properties](https://www.red-bean.com/sgf/go.html)

The SGF `RU` property selects one [Boards rule profile](src/games/go/sgf-rules.ts) for the whole game. Put it in the root node or omit it to use **Boards situational superko**. Matching ignores case and extra whitespace. An empty, unrecognized or misplaced name stops import and reports the value. Export uses the canonical name. These profiles cover scoring, ko and suicide. Komi comes from `KM` and defaults to zero. Use Boards JSON for custom scoring weights that no SGF profile can represent.

| Exported name | Other accepted names | Scoring | Ko | Suicide |
| --- | --- | --- | --- | --- |
| Boards situational superko | AGA | Area | Situational superko | No |
| Boards simple ko | | Area | Simple | No |
| Japanese | Korean | Territory | Simple | No |
| Chinese | | Area | Positional superko | No |
| New Zealand | NZ, NewZealand, New-Zealand, New_Zealand | Area | Situational superko | Yes |
| Tromp-Taylor | Tromp Taylor, TrompTaylor, Tromp_Taylor | Area | Positional superko | Yes |

Use **More** to export PGN from standard Chess or Chess960 and SGF from compatible two-color rectangular Go. The terminal `save` command chooses the format from the filename. Terminal saves must stay inside the Boards repository. You can read input files from other directories. Interchange files follow the live line and can extend it through a stored continuation. Boards JSON preserves the exact live position, each control and chance event, and clocks.

### Cleg board files

**Import game or board** and the terminal `record` command open a standalone `.cleg` file as a Go game with the standard rules and board seed `0`. The **Board Constructor** offers all 65 Goes board presets, additional square, cylindrical and hexagonal boards, and an editable Cleg program. Changes update the board preview. Programs can define functions and compose board constructors and modifiers. Text boards load their fonts from the Boards server. [Bundled font licenses](public/fonts/cleg/) · [Board presets](public/board_presets/)

Each **New game** setup for Go, Quantum Go, or Dots and Boxes draws a fresh 32-bit board seed. The preview and the game use the same seed for construction and optional shape selection. Boards saves the resolved graph and, for Dots and Boxes, the selected boundaries for replay. A saved Go game also requires the `cleg` object with its source and seed. Reopening the game uses the saved graph without drawing a new board.

Cleg programs can also use the Boards constructors `torusB(w, h)` and `hexGridB(w, h)`.

## Architecture

See [Architecture](Architecture.md) for the Rust engine, module boundaries and move formats. The [engine tests](test/engine.test.ts) compare native and WebAssembly results for every bundled Cleg preset and check that rejected replays roll back cleanly.
