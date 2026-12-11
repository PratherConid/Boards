import { graph, type Vertex } from "../../core/board.js";
import type { Direction } from "../../core/grid.js";
import { rayAttacks, type ChessGeometry } from "./geometry.js";
import { bishop, king, knight, pawn, queen, rook, white } from "./pieces.js";
import type { ChessBoard } from "./position.js";

const radius = 5;
const files = "abcdefghikl";
const nearest: readonly Direction[] = [[0, 1], [1, 0], [1, -1], [0, -1], [-1, 0], [-1, 1]];
const index = new Map<number, number>();
const cells: [number, number][] = [];
const spots: Vertex[] = [];
const key = (q: number, r: number) => (q + radius) * 11 + r + radius;
const inside = (q: number, r: number) => Math.max(Math.abs(q), Math.abs(r), Math.abs(q + r)) <= radius;
const minimum = (q: number) => Math.max(-radius, -q - radius);
const maximum = (q: number) => Math.min(radius, radius - q);

for (let q = -radius; q <= radius; q++) {
  for (let r = minimum(q); r <= maximum(q); r++) {
    index.set(key(q, r), cells.length);
    cells.push([q, r]);
    spots.push({ label: `${files[q + radius]}${r - minimum(q) + 1}`, position: [q * Math.sqrt(3) / 2, r + q / 2] });
  }
}

function offset(cell: number, dx: number, dy: number): number | undefined {
  const [x, y] = cells[cell];
  const q = x + dx, r = y + dy;
  return inside(q, r) ? index.get(key(q, r)) : undefined;
}

export const hexagonalBoard = graph({
  vertices: spots,
  edges: cells.flatMap((_, first) => nearest.flatMap(([q, r]) => {
    const second = offset(first, q, r);
    return second !== undefined && second > first ? [[first, second] as const] : [];
  })),
});

const diagonals: Direction[] = nearest.map(([q, r], i) => {
  const [a, b] = nearest[(i + 1) % nearest.length];
  return [q + a, r + b];
});
const knightLeaps: Direction[] = nearest.flatMap(([q, r], i) => [1, -1].map(turn => {
  const [a, b] = nearest[(i + turn + nearest.length) % nearest.length];
  return [2 * q + a, 2 * r + b] as const;
}));
const whiteCaptures: readonly Direction[] = [[1, 0], [-1, 1]];
const blackCaptures: readonly Direction[] = [[-1, 0], [1, -1]];
const pawnLabels = ["b1", "c2", "d3", "e4", "f5", "g4", "h3", "i2", "k1"];
const at = new Map(spots.map(({ label }, index) => [label, index]));
const mirrored = (square: number) => {
  const [q, r] = cells[square];
  return index.get(key(q, minimum(q) + maximum(q) - r))!;
};
const whitePawns = new Set(pawnLabels.map(label => at.get(label)!));
const blackPawns = new Set([...whitePawns].map(mirrored));
const tile = (square: number) => {
  const [q, r] = cells[square];
  return (15 + q - r) % 3;
};
const shades = ["#eadbb9", "#a5b3a1", "#738b78"];
export const hexagonalTileColors = spots.map((_, square) => shades[tile(square)]);

const geometry: ChessGeometry = {
  orthogonal: nearest, diagonal: diagonals, compass: [...nearest, ...diagonals], knightLeaps,
  rays: rayAttacks(nearest, diagonals), reach: radius * 2, offset,
  pawnCaptures: side => side === white ? whiteCaptures : blackCaptures,
  pawnStart: (square, side) => (side === white ? whitePawns : blackPawns).has(square),
  cellColor: tile,
};

export function startingHexagonalChess(): ChessBoard {
  const squares = cells.map(() => 0);
  const pieces = [[king, ["g1"]], [queen, ["e1"]], [rook, ["c1", "i1"]],
    [knight, ["d1", "h1"]], [bishop, ["f1", "f2", "f3"]], [pawn, pawnLabels]] as const;
  for (const [piece, placements] of pieces) {
    for (const label of placements) {
      const square = at.get(label)!;
      squares[square] = piece;
      squares[mirrored(square)] = -piece;
    }
  }
  return { width: 11, height: 11, squares, side: white, castleLines: [], castling: 0, variant: "hexagonal", geometry,
    enPassant: null, halfmoves: 0, fullmove: 1 };
}
