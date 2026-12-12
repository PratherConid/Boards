# Boards

Boards is a platform for graph-based board games. It supports human play and local random self-play, with shared move and replay APIs designed for a future AI engine.

**Pre-production.** Backward compatibility with earlier Boards versions is optional during development. Edits may change APIs, network protocols, database schemas, and saved-game formats. Keep the code readable and maintainable, with clear interfaces between modules. [Code quality guidelines](Roadmap.md#code-quality)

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

In Windows PowerShell, use `npm.cmd` if the shell blocks `npm.ps1`. The build also recognizes an optional project-local rustup installation under `.rust/cargo` and `.rust/rustup`.

Open `http://127.0.0.1:4173`. The site opens a local Chess game. Use **New game** to choose a ruleset and board, or **Connect** to register or log in. Local games live in the current tab until you reload or close it. Use **More → Export game** to keep a JSON copy, then **Import game or preset** to reopen it.

For online play, connect to the same Boards server. You can sign in as different players in two tabs or windows of one browser. If a copied tab opens with the first player's account, choose **Switch account** to sign in as the second player there. **Connect** accepts a server URL, match link, or match ID.

- **Set up a room.** Choose **Online** in **New game**. Set each seat to **Me**, **Open**, or **Invite**. Repeat a username to offer several seats together. Choose no seats for yourself to host as a spectator. For a private game, turn off listing and invite the other players by username. You can change invitations in the **Game** panel while waiting.
- **Play several seats.** Accept once to take every seat reserved for you. If the host enabled random assignment, the server shuffles the seats when everyone joins. When you control multiple active seats, **Resign** asks which one to give up.
- **Track games.** The games sidebar shows invitations, rewind votes, and updates while you play or review another game. Open a listed match as a spectator and choose **Follow game** in the **Game** panel to receive updates. Click your account name and choose **My archive** to reopen finished games you played, hosted, or followed.
- **Read chat.** Each local game keeps a conversation for the life of the tab. The server saves online conversations with their games. Open **Chat** and choose **Load earlier messages** to read older pages.

While reviewing an earlier position in a local game, make a move to explore a branch. Seated players can also branch from earlier positions in a finished online game. The single triangles step through positions. The double triangles jump 10 plies along the displayed branch, stopping at its start or end. The triangles with bars go directly to either end. Use **Live** to return to the live position. Open **More** and choose **Play from this position locally** to copy the tree and continue from the viewed node in an untimed local game.

**History** shows the selected line newest first, with up to 25 rows per page. Alternatives share a row. Use the page buttons above the tree to browse newer or older positions without changing the board. Select a position to review it. The board's navigation controls bring the selected row into view.

Enter `s` in the browser command bar or terminal to start **random self-play** from the live position of any local game. This clears an unfinished selection and plays all seats. Enter `s` again to stop. In the browser you can also click **Stop self-play** or press Escape. The board updates while play runs and the history panel catches up when it stops. Switching games stops the run. Go passes only when no placement is available, so games can run for a long time. Set `maxPlies` in the Go rules for a fixed upper bound.

The game picker includes Chess, Chess960, generalized Go, English checkers, international draughts, Othello, Gomoku, Hex, Dots and Boxes, and Amazons. Experimental Chess boards include 8×10, 10×8, an 8×8 cylinder with the outer files joined, and Gliński's 91-cell hexagonal board. Chess960 accepts a starting position number and uses the king and rook squares for castling input. [FIDE Chess960 rules](https://handbook.fide.com/chapter/E012023) · [Cylinder Chess reference](https://www.chessvariants.com/dictionary/cv-guide.pdf#page=9) · [Hexagonal Chess rules](https://www.chessvariants.com/books.dir/cecv/203212.pdf#page=2)

Chess automatically recognizes common dead material, forced lines that eliminate mating possibilities, and sealed pawn walls. Players can use an agreed draw for other dead positions. [FIDE Laws of Chess](https://handbook.fide.com/chapter/E012023)

International draughts uses maximum captures and flying kings. Hex offers the swap opening rule and highlights the completed connection. [International draughts rules](https://www.fmjd.org/docs/Annex_1.pdf) · [Hex rules](https://webhomes.maths.ed.ac.uk/~csangwin/hex/index.html)

Othello and Checkers let you set board width and height independently, up to 16,384 squares in total. Othello starts with four discs near the center. Checkers offers **English checkers · 8×8** and **International draughts · 10×10** as presets. You can resize either preset and play with its rules. Checkers starts both sides with the same number of pieces and crowns on the far rank.

In Gomoku, set **Stones in a row to win** to a positive integer. The default is 5. Freestyle counts longer lines too. Exact length and Swap2 require exactly the chosen length. If a line wins during the Swap2 opening, the player who takes the first winning color wins when colors are chosen.

In Amazons, each turn selects an amazon, its landing square, and the square to block with an arrow. The board previews the relocation before the arrow is chosen. [Amazons rules](https://nestorgames.com/rulebooks/AMAZONS_EN.pdf)

Go includes multi-seat and multi-color presets and a **Board Constructor** with a board preview. Pick a Cleg preset or edit its program directly. Choose rules independently and configure seats, stone colors, scoring, limits, and turn order. Advanced rules are editable as JSON. Experimental Quantum Go supports local play, double and triple moves, and replay of recorded measurements. [Quantum Go rules, version 1.6](https://quantumgo.net/quantum_go_v1.6.pdf)

Dots and Boxes shares the **Board Constructor** and adds a **Shape Selector**. The default 5×5 grid has 16 claimable boxes. Select both endpoints to claim an edge. Use `(all tri)` on a triangular board such as `triB(5);`, or `(rpkn 5 (all quad))` to keep five randomly chosen quadrilaterals. Cleg quads are four-edge cycles with neither diagonal present. The preview reports the number of claimable shapes. [Dots and Boxes rules](https://mathworld.wolfram.com/DotsandBoxes.html) · [Cleg selector syntax](src/core/cleg/selectors/parse.rs)

Online Go supports up to 4,096 vertices, 12 seats, and 16 colors. The Cleg constructor can generate graphs of up to 16,384 vertices for local play.

All boards and setup previews use WebGL 2 and open with the camera directly overhead. **Reset view** returns to that angle. In Go, Quantum Go, Gomoku, and Dots and Boxes, you can select unmarked intersections directly. Go marks hoshi with small spheres and centers stones on their vertices.

Drag to orbit, Shift+drag to pan, and scroll or pinch to zoom. On touchscreens, drag with two fingers to pan. **Lock board view** disables camera gestures for the current game. Each game starts unlocked and remembers its own lock setting in this tab until you reload. **Zoom in** and **Zoom out** work while the view is locked. Arrow keys move focus across the board, and Enter selects the focused point.

Choose **Focused** next to **Panels** to hide the sidebars and secondary controls while keeping the board in the current browser window. Cancel, Rewind, Resign, and any choices needed to complete a move are centered below the board. Use **Exit focused mode** or Escape to return to the workspace.

For graph boards, open **Game details → Game → Projection matrix** to change how board dimensions map to X, Y, and Z. Press Enter or leave a field to apply it. Up and Down nudge a coefficient by 0.05. **Reset matrix** restores the Goes defaults. The projection stays with the match in the current tab.

Choose a clock in **New game** for timed play. Online clocks start when all seats are filled and pause while a rewind vote is pending. An accepted rewind preserves time already spent. The host records timeouts in game history so they replay with the rest of the match. In Chess and draughts, use the **Game** panel to offer or accept a draw online.

At the live position in an online game, **Rewind before your last move** proposes returning to just before the most recent move you played with any of your seats. To pick a different target, navigate to an earlier position on the live line and choose **Rewind to viewed position**. Each other account with an active seat votes once. Approval preserves the previous continuation in the game tree.

Set `BOARDS_DATA` to change the default database path of `data/boards.sqlite`. The default listener is `127.0.0.1:4173`. Set `BOARDS_HOST` and `BOARDS_PORT` for a different listener.

To play across a local network, set `BOARDS_HOST=0.0.0.0` on the server and open its LAN address from both devices.

For a public deployment, serve Boards through an HTTPS reverse proxy and set `BOARDS_SECURE_COOKIES=1`. Preserve the incoming `Host` header and stream match updates without buffering.

For terminal play, run `npm run cli -- chess` or `npm run cli -- go 9`. Use `npm run cli -- gomoku 9 4` to play four in a row on a 9×9 board. Run `npm run cli -- record game.json` to open a saved game. Type `help` to see the commands.

Run `npm run test:browser -- /path/to/chromium` for a browser smoke test using a temporary local server. You can also set `BOARDS_CHROMIUM` to an executable path and run `npm run test:browser`. It covers WebGL camera controls and depth picking, Chess branches, keyboard command completion, mobile Go touch play, landscape command entry, and reconnect after a temporary server failure. Each scenario starts with a fresh browser profile and server. To run a subset, append one or more [scenario names](test/browser-smoke.mjs), as in `npm run test:browser -- /path/to/chromium mobile rewind`.

### Exchange Chess and Go records

**Import game or preset** and the terminal `record` command accept one PGN or Go SGF game per file. PGN imports Chess and Chess960 moves, including FEN starts and nested variations. Go SGF imports rectangular boards, root setup stones, komi, passes, and variations. Both import the declared main-line result. Comments and board markup are omitted. [PGN specification](https://www.saremba.de/chessgml/standards/pgn/pgn-complete.htm) · [SGF specification](https://www.red-bean.com/sgf/sgf4.html) · [Go SGF properties](https://www.red-bean.com/sgf/go.html)

Use **More** to export PGN from standard Chess or Chess960 and SGF from compatible two-color rectangular Go. The terminal `save` command chooses the format from the filename. Interchange files follow the live line and can extend it through a stored continuation. Boards JSON preserves the exact live position, each control and chance event, and clocks.

### Import from Goes

**Import game or preset** accepts Boards JSON records, Goes presets and finished games, and Cleg board files. The **Board Constructor** offers all 65 Goes board presets, a 5×5 preset, and an editable Cleg program. Changes update the board preview. Programs can define functions and compose board constructors and modifiers. Text boards load their fonts from the Boards server. [Bundled font licenses](public/fonts/cleg/) · [Board presets](public/board_presets/)

Each **New game** setup for Go or Dots and Boxes draws a fresh 32-bit board seed. The preview and the game use the same seed for construction and optional shape selection. Boards saves the resolved graph and, for Dots and Boxes, the selected boundaries for replay.

The command-line importer writes a Boards record with resolved vertices and edges. Standalone Cleg files use seed `0`. Goes records use the recorded `boardSeed`, and replay of a randomized finished game requires that seed.

```sh
npm run import:goes -- board.cleg board.json
npm run import:goes -- finished-game.json boards-game.json
```

Cleg programs can also use the Boards constructors `torusB(w, h)` and `hexGridB(w, h)`.

## Architecture

See [Architecture](Architecture.md) for the Rust engine, module boundaries and move formats. The [engine tests](test/engine.test.ts) compare native and WebAssembly results for every bundled Cleg preset and check that rejected replays roll back cleanly.
