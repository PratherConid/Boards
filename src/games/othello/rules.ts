import { graph, rectangularBoard } from "../../core/board.js";
import { compass, gridOffset, type Direction } from "../../core/grid.js";
import { enumeratedInput, pass, vertex, type MoveChoice } from "../../core/move.js";
import type { GameResult, Rules } from "../../core/rules.js";

interface OthelloPosition {
  readonly discs: readonly number[];
  readonly next: number;
  readonly ply: number;
  readonly ending: GameResult | null;
}

type OthelloMove = MoveChoice & { readonly target?: number; readonly flipped?: readonly number[] };
const size = 8;
const count = size * size;
const black = 1;
const white = 2;

function line(discs: readonly number[], target: number, color: number, [dx, dy]: Direction): number[] {
  const flipped: number[] = [];
  let candidate = gridOffset(target, dx, dy, size);
  while (candidate !== undefined && discs[candidate] === 3 - color) {
    flipped.push(candidate);
    candidate = gridOffset(candidate, dx, dy, size);
  }
  return candidate !== undefined && discs[candidate] === color ? flipped : [];
}

function placements(discs: readonly number[], color: number) {
  return discs.flatMap((disc, target) => {
    if (disc !== 0) return [];
    const flipped = compass.flatMap(direction => line(discs, target, color, direction));
    return flipped.length ? [{ target, flipped }] : [];
  });
}

export function othelloRules(): Rules<OthelloPosition> {
  const board = graph(rectangularBoard(size, size));
  const discs = Array<number>(count).fill(0);
  discs[27] = discs[36] = white;
  discs[28] = discs[35] = black;
  const initial: OthelloPosition = { discs, next: black, ply: 0, ending: null };
  const cache = new WeakMap<OthelloPosition, { result: GameResult | null; choices: OthelloMove[]; scores: number[] }>();
  function viewState(position: OthelloPosition) {
    const known = cache.get(position);
    if (known) return known;
    const available = position.ending ? [] : placements(position.discs, position.next);
    const scores = [black, white].map(color => position.discs.filter(disc => disc === color).length);
    let result = position.ending;
    const choices: OthelloMove[] = available.map(move => ({
      ...move, move: { fields: { at: vertex(move.target) } }, selections: [move.target],
      label: `${position.next === black ? "Black" : "White"} ${board.vertices[move.target].label}`,
    }));
    if (!result && !choices.length) {
      if (placements(position.discs, 3 - position.next).length) choices.push({ move: pass, label: "Pass", selections: [] });
      else result = { winners: scores.flatMap((score, seat) => score > scores[1 - seat] ? [seat] : []), reason: "Neither player can move" };
    }
    const state = { result, choices, scores };
    cache.set(position, state);
    return state;
  }
  const input = enumeratedInput(count, [], (position: OthelloPosition) => viewState(position).choices);

  return {
    id: "othello", version: 1, title: "Othello", boardStyle: "squares", board, seats: ["Black", "White"], palette: [],
    colors: ["#26302c", "#fff8e4"], initial: () => initial, input,
    view(position) {
      const { result, scores } = viewState(position);
      return {
        actor: result ? null : position.next - 1, result, scores, ply: position.ply,
        pieces: position.discs.map(disc => disc ? { kind: "disc", color: disc - 1 } : null),
      };
    },
    play(position, move) {
      const choice = input.validate(position, move);
      const discs = [...position.discs];
      if (choice.target !== undefined) {
        discs[choice.target] = position.next;
        for (const square of choice.flipped ?? []) discs[square] = position.next;
      }
      return { discs, next: 3 - position.next, ply: position.ply + 1, ending: null };
    },
    forcedMove(position) {
      const { choices } = viewState(position);
      return choices.length === 1 && choices[0].target === undefined ? pass : undefined;
    },
    resign(position, actor) {
      if (viewState(position).result || (actor !== 0 && actor !== 1)) throw new Error("That seat cannot resign.");
      return { ...position, ending: { winners: [1 - actor], reason: "Resignation" } };
    },
    lastVertices(move) {
      const at = move.fields.at;
      return at?.kind === "vertex" ? [at.id] : [];
    },
  };
}
