import { graph } from "../../core/board.js";
import { checkGridDimensions, type GridDimensions } from "../../core/grid.js";
import { incrementalInput, vertices, type Move, type MoveChoice, type VertexList } from "../../core/move.js";
import type { GameResult, Rules } from "../../core/rules.js";
import { rectangularBoard } from "../../core/topologies.js";
import { endgameDeadline } from "./endgame.js";
import { man, playable, type CheckerSide } from "./movement.js";
import { movePaths } from "./move-paths.js";

export type CheckersVariant = "english" | "international";

interface CheckersChoice extends MoveChoice<Move<{ squares: VertexList }>> {
  readonly after: readonly number[];
  readonly capture: boolean;
}

export interface CheckersGameConfig {
  readonly game: "checkers";
  readonly variant?: CheckersVariant;
  readonly dimensions?: GridDimensions;
}

export const checkersPresets = {
  english: { label: "English checkers", width: 8, height: 8 },
  international: { label: "International draughts", width: 10, height: 10 },
} as const;

export function resolveCheckersConfig({ variant = "english", dimensions }: CheckersGameConfig) {
  if (variant !== "english" && variant !== "international") throw new Error("Unknown checkers variant.");
  const size = dimensions === undefined ? checkersPresets[variant] : dimensions;
  checkGridDimensions(size, 3);
  return { game: "checkers", variant, dimensions: { width: size.width, height: size.height } } as const;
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
function startingPieces(width: number, height: number): number[] {
  const homeRows = Math.max(1, Math.floor((height - 2) / 2));
  const squares = Array.from({ length: width * height }, (_, square) => {
    if (!playable(square, width)) return 0;
    const row = Math.floor(square / width);
    return row < homeRows ? man : row >= height - homeRows ? -man : 0;
  });
  // On these rectangles the lower home rows have one extra playable square.
  if (width % 2 === 1 && height % 2 === 0 && homeRows % 2 === 1) squares[0] = 0;
  return squares;
}

function pieces(squares: readonly number[], captureTargets?: ReadonlySet<number>) {
  return squares.map((piece, at) => piece ? {
    kind: Math.abs(piece) === man ? "disc" : "king-disc", color: piece > 0 ? 0 : 1,
    ...(captureTargets?.has(at) && { captureTarget: true }),
  } : null);
}

export function checkersRules(
  setup?: readonly number[], side: CheckerSide = 1, variant: CheckersVariant = "english", dimensions?: GridDimensions,
): Rules<CheckersPosition, CheckersChoice> {
  const { dimensions: { width, height } } = resolveCheckersConfig({ game: "checkers", variant, dimensions });
  const international = variant === "international";
  const style = { width, height, international };
  const count = width * height;
  const squares = setup ?? startingPieces(width, height);
  if (squares.length !== count || squares.some((piece, square) => ![-2, -1, 0, 1, 2].includes(piece) || (!!piece && !playable(square, width)))
      || (side !== 1 && side !== -1)) throw new Error("Invalid checkers position.");
  const definition = rectangularBoard(width, height);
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
    if (!options(position).choices.length) return { kind: "no-moves", winners: [1 - player(position.side)], reason: "No legal moves" };
    if (position.quiet >= (international ? 50 : 80)) {
      return { kind: "move-limit", winners: [], reason: international ? "Twenty-five king moves per player without a capture" : "Forty moves per player without progress" };
    }
    if (position.endgameDeadline !== undefined && position.ply >= position.endgameDeadline) {
      return { kind: "move-limit", winners: [], reason: "Endgame move limit reached" };
    }
    const key = position.repetitions.at(-1);
    if (position.repetitions.filter(previous => previous === key).length >= 3) {
      return { kind: "repetition", winners: [], reason: "Threefold repetition" };
    }
    return null;
  }
  const input = incrementalInput<CheckersPosition, CheckersChoice>(count, [], (position, prefix) => {
    if (result(position)) return { next: [] };
    const { choices, capture, follow } = options(position);
    if (!prefix.length) return { next: choices };
    if (!choices.includes(prefix[0])) return { next: [] };
    const trail = follow(prefix);
    if (!trail) return { next: [] };
    const notation = prefix.map(square => board.vertices[square].label).join(capture ? "×" : "–");
    return {
      next: trail.next,
      complete: trail.complete ? {
        selections: prefix, label: notation, move: { fields: { squares: vertices(...prefix) } },
        after: trail.squares, capture,
      } : undefined,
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
      if (!prefix.length) return undefined;
      const { capture, follow } = options(position);
      if (!capture && prefix.length === 1) return undefined;
      const trail = follow(prefix);
      return trail && pieces(trail.squares, trail.captureTargets);
    },
    play(position, { selections: path, after, capture }) {
      const side = position.side === 1 ? -1 : 1;
      const ply = position.ply + 1;
      return {
        squares: after, side, ply, ending: null,
        quiet: capture || Math.abs(position.squares[path[0]]) === man ? 0 : position.quiet + 1,
        repetitions: [...position.repetitions, positionKey(after, side)],
        endgameDeadline: international ? endgameDeadline(after, ply, position.endgameDeadline) : undefined,
      };
    },
    resign(position, actor) {
      if (result(position) || (actor !== 0 && actor !== 1)) throw new Error("That seat cannot resign.");
      return { ...position, ending: { kind: "resignation", winners: [1 - actor], reason: "Resignation" } };
    },
    agreeDraw(position) {
      return { ...position, ending: { kind: "agreement", winners: [], reason: "Draw by agreement" } };
    },
  };
}
