import { readFile, writeFile } from "node:fs/promises";
import { basename } from "node:path";
import { createInterface } from "node:readline/promises";
import { stdin, stdout } from "node:process";
import { parseCommand } from "./core/commands.js";
import type { GameConfig } from "./games/catalog.js";
import type { CheckersVariant } from "./games/checkers/rules.js";
import { standardGo } from "./games/go/config.js";
import { readMatchFile, writeMatchFile } from "./match/files.js";
import { MatchSession } from "./match/session.js";

function config(game: string, argument?: string): GameConfig {
  switch (game) {
    case "chess": return { game, fen: argument };
    case "chess960": return { game: "chess", variant: "chess960", number: Number(argument ?? 518) };
    case "hex-chess": return { game: "chess", variant: "hexagonal" };
    case "go": return { game, rules: standardGo(Number(argument ?? 9)) };
    case "checkers": return { game, ...(argument && { variant: argument as CheckersVariant }) };
    case "othello": return { game };
    case "amazons": return { game };
    case "dots": return { game };
    case "gomoku":
    case "hex":
    case "quantum-go": return { game, ...(argument && { size: Number(argument) }) };
    default: throw new Error("Choose chess, chess960, hex-chess, go, checkers, othello, gomoku, hex, dots, amazons, quantum-go, or record.");
  }
}

async function readGame(path?: string): Promise<MatchSession> {
  if (!path) throw new Error("Supply the path to a game record.");
  return readMatchFile(basename(path), await readFile(path, "utf8"));
}

const [, , requested = "chess", argument] = process.argv;
let session = requested === "record"
  ? await readGame(argument) : new MatchSession(config(requested, argument), requested);
let viewed = session.head;
let draft: number[] = [];
const reader = createInterface({ input: stdin, output: stdout });

function display() {
  const { game } = session;
  const { board, seats, id } = game.info;
  const view = game.view(viewed);
  const symbols = { pawn: "P", king: "K", queen: "Q", rook: "R", bishop: "B", knight: "N", amazon: "A", arrow: "X" };
  const rows = new Map<number, string[]>();
  const grid = board.vertices.every(({ position }) => position.length === 2 && position.every(Number.isInteger));
  if (view.decoration) {
    const lines = board.edges.flatMap(([a, b], id) => {
      const color = view.decoration!.edgeColors[id];
      return color === null ? [] : [`${board.vertices[a].label}–${board.vertices[b].label} ${seats[color]}`];
    });
    console.log(lines.length ? lines.join(" · ") : "No edges claimed");
    console.log(`Score ${view.scores?.join("–") ?? ""}`);
  } else if (grid) {
    for (const [index, { position: [, row] }] of board.vertices.entries()) {
      const piece = view.pieces[index];
      let symbol = piece ? (symbols[piece.kind as keyof typeof symbols] ?? String(piece.color + 1)) : ".";
      if (piece?.color === 1 && (id === "chess" || id === "amazons")) symbol = symbol.toLowerCase();
      const line = rows.get(row) ?? [];
      line.push(symbol);
      rows.set(row, line);
    }
    for (const [row, figures] of [...rows.entries()].sort(([a], [b]) => b - a)) {
      console.log(`${row + 1}  ${figures.join(" ")}`);
    }
  } else {
    const occupied = view.pieces.flatMap((piece, at) => piece ? [
      `${board.vertices[at].label} ${piece.label ?? piece.kind} (${piece.color + 1})`,
    ] : []);
    console.log(occupied.length ? occupied.join(" · ") : "Empty board");
  }
  const result = view.result
    ? `${view.result.reason}. ${view.result.winners.map(seat => seats[seat]).join(", ") || "Draw"}`
    : view.actor === null ? view.notice ?? "Resolving position" : `${seats[view.actor]} to move`;
  console.log(`Node ${viewed} · ply ${view.ply} · ${result}`);
}

function commit() {
  const actions = session.game.actions(viewed, draft);
  if (!actions.canFinish) throw new Error("Complete the move before submitting.");
  const selection = [...draft, actions.finish];
  viewed = viewed === session.head ? session.submit(session.revision, selection) : session.variation(viewed, selection);
  draft = [];
}

display();
console.log("Type help for commands.");
for await (const input of reader) {
  try {
    const command = parseCommand(input);
    const { game, head } = session;
    switch (command.kind) {
      case "quit": reader.close(); break;
      case "help":
        console.log("play e2 e4 | play Nf3 | play D4 [stone] | pass | finish | cancel | moves | board | back | next | goto id | live | rewind | resign | draw | save file | load file | quit");
        break;
      case "board": display(); break;
      case "moves": {
        const actions = game.actions(viewed, draft);
        console.log([
          ...actions.vertices.map(id => game.info.board.vertices[id].label),
          ...actions.options.map(option => option.id),
          ...(actions.canFinish ? [actions.finishLabel] : []),
        ].join(" "));
        break;
      }
      case "play": {
        draft = game.selectLabels(viewed, draft, command.targets);
        const options = game.actions(viewed, draft);
        if (options.canFinish && options.vertices.length === 0 && options.options.length === 0) {
          commit();
          display();
        } else {
          console.log("Selection stored. Enter moves to see available continuations.");
        }
        break;
      }
      case "pass":
        if (draft.length || game.actions(viewed).finishLabel !== "Pass") throw new Error("Passing is unavailable.");
        commit();
        display();
        break;
      case "finish": commit(); display(); break;
      case "cancel": draft = []; break;
      case "back":
      case "next":
      case "go":
      case "live": {
        const node = game.describe(viewed);
        if (command.kind === "next" && node.children.length > 1) {
          console.log(`Continuations: ${node.children.map(id => `${id} ${game.describe(id).label}`).join(" · ")}. Use goto.`);
          break;
        }
        const target = command.kind === "go" ? command.node : command.kind === "live" ? head
          : command.kind === "back" ? node.parent ?? viewed : node.children[0] ?? viewed;
        game.describe(target);
        viewed = target;
        draft = [];
        display();
        break;
      }
      case "resign": {
        const actor = game.view(viewed).actor;
        if (actor === null || viewed !== head) throw new Error("Resign from an active live position.");
        viewed = session.resign(session.revision, actor);
        draft = [];
        display();
        break;
      }
      case "draw":
        if (viewed !== head) throw new Error("Agree to a draw from the live position.");
        viewed = session.agreeDraw(session.revision);
        draft = [];
        display();
        break;
      case "rewind":
        viewed = session.rewind(session.revision, viewed);
        draft = [];
        display();
        break;
      case "save": {
        await writeFile(command.path, writeMatchFile(basename(command.path), session));
        console.log(`Saved ${command.path}`);
        break;
      }
      case "load": {
        session = await readGame(command.path);
        viewed = session.head;
        draft = [];
        display();
        break;
      }
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
  }
}
