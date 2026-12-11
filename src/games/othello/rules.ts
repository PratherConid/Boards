import { graph } from "../../core/board.js";
import { checkGridDimensions, compass, gridOffset, type Direction, type GridDimensions } from "../../core/grid.js";
import { enumeratedInput, pass, vertex, type Move, type MoveChoice, type VertexSelection } from "../../core/move.js";
import type { GameResult, Rules } from "../../core/rules.js";
import { rectangularBoard } from "../../core/topologies.js";

export interface OthelloGameConfig {
  readonly game: "othello";
  readonly dimensions?: GridDimensions;
}

export const standardOthelloDimensions: GridDimensions = { width: 8, height: 8 };

interface OthelloPosition {
  readonly discs: readonly number[];
  readonly next: number;
  readonly ply: number;
  readonly ending: GameResult | null;
}

type OthelloMove = MoveChoice<Move<{ at: VertexSelection }> | typeof pass> & {
  readonly flipped?: readonly number[];
};
const black = 1;
const white = 2;

function line(
  discs: readonly number[], target: number, color: number, [dx, dy]: Direction, { width, height }: GridDimensions,
): number[] {
  const flipped: number[] = [];
  let candidate = gridOffset(target, dx, dy, width, height);
  while (candidate !== undefined && discs[candidate] === 3 - color) {
    flipped.push(candidate);
    candidate = gridOffset(candidate, dx, dy, width, height);
  }
  return candidate !== undefined && discs[candidate] === color ? flipped : [];
}

function placements(discs: readonly number[], color: number, dimensions: GridDimensions) {
  return discs.flatMap((disc, target) => {
    if (disc !== 0) return [];
    const flipped = compass.flatMap(direction => line(discs, target, color, direction, dimensions));
    return flipped.length ? [{ target, flipped }] : [];
  });
}

export function othelloRules(dimensions = standardOthelloDimensions): Rules<OthelloPosition, OthelloMove> {
  checkGridDimensions(dimensions, 2);
  const { width, height } = dimensions;
  const size = { width, height };
  const count = width * height;
  const board = graph(rectangularBoard(width, height));
  const discs = Array<number>(count).fill(0);
  const center = Math.floor((height - 2) / 2) * width + Math.floor((width - 2) / 2);
  discs[center] = discs[center + width + 1] = white;
  discs[center + 1] = discs[center + width] = black;
  const initial: OthelloPosition = { discs, next: black, ply: 0, ending: null };
  const cache = new WeakMap<OthelloPosition, { result: GameResult | null; choices: OthelloMove[]; scores: number[] }>();
  function viewState(position: OthelloPosition) {
    const known = cache.get(position);
    if (known) return known;
    const available = position.ending ? [] : placements(position.discs, position.next, size);
    const scores = [black, white].map(color => position.discs.filter(disc => disc === color).length);
    let result = position.ending;
    const choices: OthelloMove[] = available.map(move => ({
      flipped: move.flipped, move: { fields: { at: vertex(move.target) } }, selections: [move.target],
      label: `${position.next === black ? "Black" : "White"} ${board.vertices[move.target].label}`,
    }));
    if (!result && !choices.length) {
      if (placements(position.discs, 3 - position.next, size).length) choices.push({ move: pass, label: "Pass", selections: [] });
      else result = { kind: "no-moves", winners: scores.flatMap((score, seat) => score > scores[1 - seat] ? [seat] : []), reason: "Neither player can move" };
    }
    const state = { result, choices, scores };
    cache.set(position, state);
    return state;
  }
  const input = enumeratedInput(count, [], (position: OthelloPosition) => viewState(position).choices);

  return {
    id: "othello", version: 1, title: "Othello", board, seats: ["Black", "White"], palette: [],
    colors: ["#26302c", "#fff8e4"], initial: () => initial, input,
    view(position) {
      const { result, scores } = viewState(position);
      return {
        actor: result ? null : position.next - 1, result, scores, ply: position.ply,
        pieces: position.discs.map(disc => disc ? { kind: "disc", color: disc - 1 } : null),
      };
    },
    play(position, { move, flipped }) {
      const discs = [...position.discs];
      if (move.fields.at) {
        discs[move.fields.at.id] = position.next;
        for (const square of flipped ?? []) discs[square] = position.next;
      }
      return { discs, next: 3 - position.next, ply: position.ply + 1, ending: null };
    },
    forcedMove(position) {
      const { choices } = viewState(position);
      return choices.length === 1 && choices[0].move === pass ? pass : undefined;
    },
    resign(position, actor) {
      if (viewState(position).result || (actor !== 0 && actor !== 1)) throw new Error("That seat cannot resign.");
      return { ...position, ending: { kind: "resignation", winners: [1 - actor], reason: "Resignation" } };
    },
    lastVertices(move) {
      const at = move.fields.at;
      return at?.kind === "vertex" ? [at.id] : [];
    },
  };
}
