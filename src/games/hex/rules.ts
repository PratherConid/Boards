import { graph, type BoardGraph } from "../../core/board.js";
import { enumeratedInput, option, vertex, type Move, type MoveChoice, type OptionSelection, type VertexSelection } from "../../core/move.js";
import type { GameResult, Rules } from "../../core/rules.js";
import { hexBoard } from "../../core/topologies.js";

export interface HexGameConfig {
  readonly game: "hex";
  readonly size?: number;
  readonly swap?: boolean;
}

type HexChoice = MoveChoice<Move<{ at: VertexSelection }> | Move<{ opening: OptionSelection<"swap"> }>>;

interface Position {
  readonly cells: readonly number[];
  readonly actor: number;
  readonly seatColors: readonly [number, number];
  readonly ply: number;
  readonly result: GameResult | null;
  readonly chain: readonly number[];
}

function connection(board: BoardGraph, cells: readonly number[], first: readonly number[], last: ReadonlySet<number>, stone: number) {
  const queue = first.filter(at => cells[at] === stone);
  const parents = new Map<number, number>(queue.map(at => [at, -1]));
  for (let index = 0; index < queue.length; index++) {
    const at = queue[index];
    if (last.has(at)) {
      const chain: number[] = [];
      for (let link = at; link !== -1; link = parents.get(link)!) chain.push(link);
      return chain;
    }
    for (const next of board.neighbors[at]) {
      if (cells[next] !== stone || parents.has(next)) continue;
      parents.set(next, at);
      queue.push(next);
    }
  }
  return [];
}

const colors = ["#b14b3f", "#385d9c"] as const;
const seats = ["Player 1", "Player 2"] as const;
const palette = [{ id: "swap", label: "Swap colors" }] as const;
const colorNames = ["Red", "Blue"] as const;

export const hexDefaults = { size: 11, swap: true } as const;

export function hexRules(size: number = hexDefaults.size, swap: boolean = hexDefaults.swap): Rules<Position, HexChoice> {
  if (!Number.isInteger(size) || size < 3 || size > 19) throw new Error("Hex supports board widths from 3 to 19.");
  if (typeof swap !== "boolean") throw new Error("The Hex swap setting must be true or false.");
  const board = graph(hexBoard(size, size));
  const cells = board.vertices.map(() => 0);
  const edges = Array.from({ length: size }, (_, id) => id);
  const goals = [
    { first: edges, last: edges.map(id => cells.length - size + id) },
    { first: edges.map(id => id * size), last: edges.map(id => (id + 1) * size - 1) },
  ];
  const end = goals.map(goal => new Set(goal.last));
  const initial: Position = { cells, ply: 0, actor: 0, seatColors: [0, 1], result: null, chain: [] };
  const cache = new WeakMap<Position, HexChoice[]>();
  const maySwap = (position: Position) => swap && position.ply === 1;
  const input = enumeratedInput(board.vertices.length, palette, (position: Position) => {
    const cached = cache.get(position);
    if (cached) return cached;
    if (position.result) return [];
    const choices: HexChoice[] = position.cells.flatMap((stone, at) => stone ? [] : [{
      move: { fields: { at: vertex(at) } }, selections: [at],
      label: `${colorNames[position.seatColors[position.actor]]} ${board.vertices[at].label}`,
    }]);
    if (maySwap(position)) choices.push({
      move: { fields: { opening: option("swap") } }, selections: [cells.length], label: "Swap colors",
    });
    cache.set(position, choices);
    return choices;
  });
  return {
    id: "hex", version: 1, title: "Hex", board, seats, colors, palette,
    markers: goals.map(({ first, last }, color) => ({ vertices: [...first, ...last], label: `${colorNames[color]} goal edge`, color })),
    initial: () => initial, input,
    view(position) {
      return {
        actor: position.result ? null : position.actor, ply: position.ply, result: position.result,
        pieces: position.cells.map(color => color ? { kind: "stone", color: color - 1, label: colorNames[color - 1] } : null),
        seatColors: position.seatColors, highlighted: position.chain,
        ...(maySwap(position) && !position.result && { notice: "Place a stone or swap colors" }),
      };
    },
    play(position, { move: { fields } }) {
      const next = { ...position, ply: position.ply + 1, actor: 1 - position.actor };
      if ("opening" in fields) return { ...next, seatColors: [1, 0] };
      const at = fields.at.id;
      const after = [...position.cells];
      const color = position.seatColors[position.actor];
      after[at] = color + 1;
      const chain = connection(board, after, goals[color].first, end[color], color + 1);
      return {
        ...next, cells: after, chain,
        result: chain.length ? { kind: "goal", winners: [position.actor], reason: "Connected opposite edges" } : null,
      };
    },
    resign(position, actor) {
      if (position.result || (actor !== 0 && actor !== 1)) throw new Error("That seat cannot resign.");
      return { ...position, result: { kind: "resignation", winners: [1 - actor], reason: "Resignation" } };
    },
    lastVertices(move) {
      return "at" in move.fields ? [move.fields.at.id] : [];
    },
  };
}
