import { graph } from "../../core/board.js";
import { gridOffset } from "../../core/grid.js";
import { incrementalInput, vertex, type Move, type MoveChoice, type VertexSelection } from "../../core/move.js";
import type { GameResult, Rules } from "../../core/rules.js";
import { rectangularBoard } from "../../core/topologies.js";
import { openingChoices, openingSelections, swapOptions, type OpeningMove, type OpeningPhase } from "./opening.js";

type GomokuChoice = MoveChoice<OpeningMove | Move<{ at: VertexSelection }>>;

export type GomokuVariant = "freestyle" | "exact-five" | "swap2";

export interface GomokuGameConfig {
  readonly game: "gomoku";
  readonly variant?: GomokuVariant;
  readonly size?: number;
}

interface GomokuPosition {
  readonly stones: readonly number[];
  readonly actor: number;
  readonly black: number | null;
  readonly phase: OpeningPhase;
  readonly ply: number;
  readonly result: GameResult | null;
}

function lineLength(stones: readonly number[], at: number, width: number, dx: number, dy: number): number {
  let length = 1;
  for (const sign of [-1, 1]) {
    let cursor = gridOffset(at, dx * sign, dy * sign, width);
    while (cursor !== undefined && stones[cursor] === stones[at]) {
      length++;
      cursor = gridOffset(cursor, dx * sign, dy * sign, width);
    }
  }
  return length;
}

export const gomokuDefaults = { variant: "freestyle", size: 15 } as const;

export function gomokuRules(variant: GomokuVariant = gomokuDefaults.variant, width: number = gomokuDefaults.size): Rules<GomokuPosition, GomokuChoice> {
  if (!["freestyle", "exact-five", "swap2"].includes(variant)
      || !Number.isInteger(width) || width < 5 || width > 30) {
    throw new Error("Choose a Gomoku variant and a square board from 5 to 30 intersections wide.");
  }
  const board = graph(rectangularBoard(width, width));
  const count = board.vertices.length;
  const palette = variant === "swap2" ? swapOptions : [];
  const initial: GomokuPosition = {
    stones: Array<number>(count).fill(0), actor: 0, black: variant === "swap2" ? null : 0,
    phase: variant === "swap2" ? "place-three" : "play", ply: 0, result: null,
  };
  const input = incrementalInput<GomokuPosition, GomokuChoice>(count, palette, (position, prefix) => {
    if (position.result) return { next: [] };
    const empty = position.stones.flatMap((stone, index) => stone ? [] : [index]);
    if (position.phase !== "play") return openingChoices(position.phase, count, empty, prefix);
    if (!prefix.length) return { next: empty };
    const [at] = prefix;
    if (prefix.length !== 1 || !empty.includes(at)) return { next: [] };
    return { next: [], complete: { selections: prefix, label: board.vertices[at].label, move: { fields: { at: vertex(at) } } } };
  }, (position, move) => {
    if (position.phase !== "play") return openingSelections(count, move);
    const field = move.fields.at;
    return field?.kind === "vertex" ? [field.id] : [];
  });

  return {
    id: "gomoku", version: 1, title: variant === "swap2" ? "Gomoku · Swap2" : "Gomoku", board,
    seats: variant === "swap2" ? ["Player 1", "Player 2"] : ["Black", "White"],
    colors: ["#282929", "#f9f5e8"], palette, initial: () => initial, input,
    view(position) {
      const seatColors = position.black === null ? [-1, -1] : [position.black, 1 - position.black];
      return {
        actor: position.result ? null : position.actor, result: position.result, ply: position.ply, seatColors,
        pieces: position.stones.map(stone => stone
          ? { kind: "stone", color: stone - 1, label: stone === 1 ? "Black" : "White" }
          : null),
      };
    },
    play(position, { move: { fields } }) {
      const stones = [...position.stones];
      const ply = position.ply + 1;
      if ("opening" in fields) {
        const colors = position.phase === "place-three" ? [1, 2, 1] : [2, 1];
        fields.opening.ids.forEach((at, index) => { stones[at] = colors[index]; });
        return { ...position, stones, ply, actor: 1 - position.actor, phase: position.phase === "place-three" ? "respond" : "final-choice" };
      }
      if ("color" in fields) {
        const black = fields.color.id === "black" ? position.actor : 1 - position.actor;
        return { ...position, black, actor: 1 - black, ply, phase: "play" };
      }
      const at = fields.at.id;
      stones[at] = position.actor === position.black ? 1 : 2;
      const wins = [[1, 0], [0, 1], [1, 1], [1, -1]].some(([dx, dy]) => {
        const length = lineLength(stones, at, width, dx, dy);
        return variant === "freestyle" ? length >= 5 : length === 5;
      });
      const result: GameResult | null = wins ? { kind: "goal", winners: [position.actor], reason: "Five in a row" }
        : stones.every(Boolean) ? { kind: "board-full", winners: [], reason: "Board is full" } : null;
      return { ...position, stones, ply, actor: 1 - position.actor, result };
    },
    resign(position, actor) {
      if (position.result || (actor !== 0 && actor !== 1)) throw new Error("That seat cannot resign.");
      return { ...position, result: { kind: "resignation", winners: [1 - actor], reason: "Resignation" } };
    },
    lastVertices(move) {
      if ("opening" in move.fields) return move.fields.opening.ids;
      return "at" in move.fields ? [move.fields.at.id] : [];
    },
  };
}
