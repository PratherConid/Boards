import { graph, rectangularBoard } from "../../core/board.js";
import { incrementalInput, vertices } from "../../core/move.js";
import type { GameResult, Rules } from "../../core/rules.js";
import { endgameDeadline } from "./endgame.js";
import { man, playable, type CheckerSide } from "./movement.js";
import { movePaths } from "./move-paths.js";

export type CheckersVariant = "english" | "international";

export interface CheckersGameConfig {
  readonly game: "checkers";
  readonly variant?: CheckersVariant;
}

interface CheckersPosition {
  readonly squares: readonly number[];
  readonly side: CheckerSide;
  readonly ply: number;
  readonly quiet: number;
  readonly repetitions: readonly string[];
  readonly ending: GameResult | null;
  readonly endgameDeadline?: number;
}

const player = (side: CheckerSide) => side === 1 ? 0 : 1;
const positionKey = (squares: readonly number[], side: CheckerSide) => `${side}:${squares.join(",")}`;
const standardPieces = (width: number) => Array.from({ length: width * width }, (_, square) => {
  const row = Math.floor(square / width);
  return playable(square, width) ? row < width / 2 - 1 ? man : row > width / 2 ? -man : 0 : 0;
});

function pieces(squares: readonly number[]) {
  return squares.map(piece => piece ? { kind: Math.abs(piece) === man ? "disc" : "king-disc", color: piece > 0 ? 0 : 1 } : null);
}

export function checkersRules(setup?: readonly number[], side: CheckerSide = 1, variant: CheckersVariant = "english"): Rules<CheckersPosition> {
  if (variant !== "english" && variant !== "international") throw new Error("Unknown checkers variant.");
  const international = variant === "international";
  const width = international ? 10 : 8;
  const style = { width, international };
  const count = width * width;
  const squares = setup ?? standardPieces(width);
  if (squares.length !== count || squares.some((piece, square) => ![-2, -1, 0, 1, 2].includes(piece) || (!!piece && !playable(square, width)))
      || (side !== 1 && side !== -1)) throw new Error("Invalid checkers position.");
  const definition = rectangularBoard(width, width);
  const board = graph({ ...definition, vertices: definition.vertices.map(v => ({ ...v, label: v.label.toLowerCase() })) });
  const initial: CheckersPosition = {
    squares: [...squares], side, ply: 0, quiet: 0, repetitions: [positionKey(squares, side)], ending: null,
    endgameDeadline: international ? endgameDeadline(squares, 0) : undefined,
  };
  const cache = new WeakMap<CheckersPosition, ReturnType<typeof movePaths>>();
  function options(position: CheckersPosition) {
    const known = cache.get(position);
    if (known) return known;
    const next = movePaths(position.squares, position.side, style);
    cache.set(position, next);
    return next;
  }
  function result(position: CheckersPosition): GameResult | null {
    if (position.ending) return position.ending;
    if (!options(position).choices.length) return { winners: [1 - player(position.side)], reason: "No legal moves" };
    if (position.quiet >= (international ? 50 : 80)) {
      return { winners: [], reason: international ? "Twenty-five king moves per player without a capture" : "Forty moves per player without progress" };
    }
    if (position.endgameDeadline !== undefined && position.ply >= position.endgameDeadline) {
      return { winners: [], reason: "Endgame move limit reached" };
    }
    const key = position.repetitions.at(-1);
    if (position.repetitions.filter(previous => previous === key).length >= 3) {
      return { winners: [], reason: "Threefold repetition" };
    }
    return null;
  }
  const input = incrementalInput<CheckersPosition>(count, [], (position, prefix) => {
    if (result(position)) return { next: [] };
    const { choices, capture, follow } = options(position);
    if (!prefix.length) return { next: choices };
    if (!choices.includes(prefix[0])) return { next: [] };
    const trail = follow(prefix);
    if (!trail) return { next: [] };
    const notation = prefix.map(square => board.vertices[square].label).join(capture ? "×" : "–");
    return {
      next: trail.next,
      complete: trail.complete ? { selections: prefix, label: notation, move: { fields: { squares: vertices(...prefix) } } } : undefined,
    };
  }, (_, move) => move.fields.squares?.kind === "vertices" ? move.fields.squares.ids : []);

  return {
    id: "checkers", version: 1, title: international ? "International draughts" : "Checkers", board,
    seats: international ? ["White", "Black"] : ["Red", "White"],
    colors: international ? ["#fff8e4", "#282929"] : ["#a5403b", "#fff8e4"], palette: [], initial: () => initial, input,
    view(position) {
      const end = result(position);
      return { actor: end ? null : player(position.side), result: end, pieces: pieces(position.squares), ply: position.ply };
    },
    preview(position, prefix) {
      if (prefix.length < 2) return undefined;
      const trail = options(position).follow(prefix);
      return trail && pieces(trail.squares);
    },
    play(position, move) {
      const path = input.validate(position, move).selections;
      const { capture, follow } = options(position);
      const trail = follow(path)!;
      const side = position.side === 1 ? -1 : 1;
      const ply = position.ply + 1;
      return {
        squares: trail.squares, side, ply, ending: null,
        quiet: capture || Math.abs(position.squares[path[0]]) === man ? 0 : position.quiet + 1,
        repetitions: [...position.repetitions, positionKey(trail.squares, side)],
        endgameDeadline: international ? endgameDeadline(trail.squares, ply, position.endgameDeadline) : undefined,
      };
    },
    resign(position, actor) {
      if (result(position) || (actor !== 0 && actor !== 1)) throw new Error("That seat cannot resign.");
      return { ...position, ending: { winners: [1 - actor], reason: "Resignation" } };
    },
    agreeDraw(position) {
      return { ...position, ending: { winners: [], reason: "Draw by agreement" } };
    },
    lastVertices(move) {
      return move.fields.squares?.kind === "vertices" ? move.fields.squares.ids : [];
    },
  };
}
