import { graph } from "../../core/board.js";
import { compass, gridOffset } from "../../core/grid.js";
import { incrementalInput, vertex, vertices, type Move, type MoveChoice, type VertexList, type VertexSelection } from "../../core/move.js";
import type { GameResult, PieceView, Rules } from "../../core/rules.js";
import { rectangularBoard } from "../../core/topologies.js";

const width = 10;
const blocker = 3;

type AmazonChoice = MoveChoice<Move<{ route: VertexList<readonly [number, number]>; arrow: VertexSelection }>>;

interface Position {
  readonly cells: readonly number[];
  readonly actor: number;
  readonly ply: number;
  readonly ending?: GameResult;
}

function selections(move: Move): readonly number[] {
  const { route, arrow } = move.fields;
  if (route?.kind !== "vertices" || route.ids.length !== 2 || arrow?.kind !== "vertex") {
    throw new Error("Select an amazon, its landing square, and the arrow's square.");
  }
  return [...route.ids, arrow.id];
}

function slides(from: number, empty: (id: number) => boolean): number[] {
  const targets: number[] = [];
  for (const [dx, dy] of compass) {
    for (let length = 1; length < width; length++) {
      const id = gridOffset(from, dx * length, dy * length, width);
      if (id === undefined || !empty(id)) break;
      targets.push(id);
    }
  }
  return targets;
}

function canLeave(from: number, cells: readonly number[]): boolean {
  return compass.some(([dx, dy]) => {
    const at = gridOffset(from, dx, dy, width);
    return at !== undefined && !cells[at];
  });
}

function starts(position: Position): number[] {
  return position.cells.flatMap((piece, at) => piece === position.actor + 1 && canLeave(at, position.cells) ? [at] : []);
}

function shifted(cells: readonly number[], from: number, to: number): number[] {
  const next = [...cells];
  next[to] = next[from];
  next[from] = 0;
  return next;
}

function pieces(cells: readonly number[]): (PieceView | null)[] {
  return cells.map(piece => piece === blocker ? { kind: "arrow", color: 2 }
    : piece ? { kind: "amazon", color: piece - 1 } : null);
}

export function amazonsRules(): Rules<Position, AmazonChoice> {
  const definition = rectangularBoard(width, width);
  const board = graph({ ...definition, vertices: definition.vertices.map(site => ({ ...site, label: site.label.toLowerCase() })) });
  const cells = Array<number>(width * width).fill(0);
  for (const at of [3, 6, 30, 39]) {
    cells[at] = 1;
    cells[width * (width - 1 - Math.floor(at / width)) + at % width] = 2;
  }
  const initial = { cells, actor: 0, ply: 0 };

  const input = incrementalInput<Position, AmazonChoice>(cells.length, [], (position, prefix) => {
    if (position.ending || prefix.length > 3) return { next: [] };
    const [from, to, arrow] = prefix;
    if (!prefix.length) return { next: starts(position) };
    if (position.cells[from] !== position.actor + 1) return { next: [] };
    const targets = slides(from, at => !position.cells[at]);
    if (prefix.length === 1) return { next: targets, hint: "Choose a landing square" };
    if (!targets.includes(to)) return { next: [] };
    const shots = slides(to, at => at === from || !position.cells[at]);
    if (prefix.length === 2) return { next: shots, hint: "Choose the square to block" };
    if (!shots.includes(arrow)) return { next: [] };
    const title = (id: number) => board.vertices[id].label;
    return { next: [], complete: {
      selections: [from, to, arrow], move: { fields: { route: vertices(from, to), arrow: vertex(arrow) } },
      label: `${title(from)}–${title(to)} / ${title(arrow)}`,
    } };
  }, (_, move) => selections(move));

  return {
    id: "amazons", version: 1, title: "Amazons", board, input,
    seats: ["White", "Black"], colors: ["#f5f4ee", "#262a33", "#673e32"], palette: [],
    initial: () => initial,
    view(position) {
      const result: GameResult | null = position.ending ?? (starts(position).length ? null : { kind: "no-moves", winners: [1 - position.actor], reason: "No legal move" });
      return { actor: result ? null : position.actor, ply: position.ply, result, pieces: pieces(position.cells) };
    },
    preview(position, prefix) {
      if (prefix.length < 2 || !input.inspect(position, prefix.slice(0, 2)).vertices.length) return undefined;
      return pieces(shifted(position.cells, prefix[0], prefix[1]));
    },
    play(position, { move: { fields } }) {
      const [from, to] = fields.route.ids;
      const next = shifted(position.cells, from, to);
      next[fields.arrow.id] = blocker;
      return { cells: next, actor: 1 - position.actor, ply: position.ply + 1 };
    },
    resign(position, actor) {
      if ((actor !== 0 && actor !== 1) || position.ending || !starts(position).length) throw new Error("This seat cannot resign.");
      return { ...position, ending: { kind: "resignation", winners: [1 - actor], reason: "Resignation" } };
    },
    lastVertices({ fields }) { return [...fields.route.ids, fields.arrow.id]; },
  };
}
