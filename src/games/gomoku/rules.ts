import { graph } from "../../core/board.js";
import { gridOffset } from "../../core/grid.js";
import { incrementalInput, vertex, type Move, type MoveChoice, type VertexSelection } from "../../core/move.js";
import type { GameResult, Rules } from "../../core/rules.js";
import { rectangularBoard } from "../../core/topologies.js";
import { openingChoices, openingSelections, swapOptions, type OpeningMove, type OpeningPhase } from "./opening.js";

type GomokuChoice = MoveChoice<OpeningMove | Move<{ at: VertexSelection }>>;

export type GomokuVariant = "freestyle" | "exact" | "swap2";

export interface GomokuGameConfig {
  readonly game: "gomoku";
  readonly variant?: GomokuVariant;
  readonly size?: number;
  readonly winLength?: number;
}

interface GomokuPosition {
  readonly stones: readonly number[];
  readonly actor: number;
  readonly black: number | null;
  readonly phase: OpeningPhase;
  readonly openingWinner?: number;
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

export const gomokuDefaults = { variant: "freestyle", size: 15, winLength: 5 } as const;

export function gomokuRules(
  variant: GomokuVariant = gomokuDefaults.variant,
  width: number = gomokuDefaults.size,
  winLength: number = gomokuDefaults.winLength,
): Rules<GomokuPosition, GomokuChoice> {
  if (!["freestyle", "exact", "swap2"].includes(variant)
      || !Number.isInteger(width) || width < 5 || width > 30) {
    throw new Error("Choose a Gomoku variant and a square board from 5 to 30 intersections wide.");
  }
  if (!Number.isSafeInteger(winLength) || winLength < 1) {
    throw new Error("Stones in a row to win must be a positive integer.");
  }
  const target = `${winLength} in a row`;
  const title = variant === "swap2" ? "Gomoku · Swap2" : "Gomoku";
  const completesLine = (stones: readonly number[], at: number) =>
    [[1, 0], [0, 1], [1, 1], [1, -1]].some(([dx, dy]) => {
      const length = lineLength(stones, at, width, dx, dy);
      return variant === "freestyle" ? length >= winLength : length === winLength;
    });
  const win = (seat: number): GameResult => ({ kind: "goal", winners: [seat], reason: target });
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
    id: "gomoku", version: 1, title: `${title} · ${variant === "freestyle" ? "At least" : "Exactly"} ${target}`, board,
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
        // Short targets can be reached before the players have chosen colors.
        let openingWinner = position.openingWinner;
        fields.opening.ids.forEach((at, index) => {
          stones[at] = colors[index];
          if (openingWinner === undefined && completesLine(stones, at)) openingWinner = stones[at];
        });
        return {
          ...position, stones, ply, openingWinner, actor: 1 - position.actor,
          phase: position.phase === "place-three" ? "respond" : "final-choice",
        };
      }
      if ("color" in fields) {
        const black = fields.color.id === "black" ? position.actor : 1 - position.actor;
        const result = position.openingWinner === undefined ? null : win(position.openingWinner === 1 ? black : 1 - black);
        return { stones, black, actor: 1 - black, ply, phase: "play", result };
      }
      const at = fields.at.id;
      stones[at] = position.actor === position.black ? 1 : 2;
      const result: GameResult | null = completesLine(stones, at) ? win(position.actor)
        : stones.every(Boolean) ? { kind: "board-full", winners: [], reason: "Board is full" } : null;
      return { ...position, stones, ply, actor: 1 - position.actor, result };
    },
    resign(position, actor) {
      if (position.result || (actor !== 0 && actor !== 1)) throw new Error("That seat cannot resign.");
      return { ...position, result: { kind: "resignation", winners: [1 - actor], reason: "Resignation" } };
    },
  };
}
