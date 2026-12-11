import { compass, diagonal, gridIndex, gridOffset, orthogonal, type Direction } from "../../core/grid.js";
import { bishop, rook, type Side } from "./pieces.js";
import type { ChessDimensions } from "./position.js";

export interface ChessGeometry {
  readonly orthogonal: readonly Direction[];
  readonly diagonal: readonly Direction[];
  readonly compass: readonly Direction[];
  readonly knightLeaps: readonly Direction[];
  readonly rays: readonly { readonly direction: Direction; readonly attacker: number }[];
  readonly reach: number;
  offset(square: number, dx: number, dy: number): number | undefined;
  pawnCaptures(side: Side): readonly Direction[];
  pawnStart(square: number, side: Side): boolean;
  cellColor(square: number): number;
}

export const knightLeaps: readonly Direction[] = [[1, 2], [1, -2], [-1, 2], [-1, -2], [2, 1], [2, -1], [-2, 1], [-2, -1]];
export const rayAttacks = (orthogonal: readonly Direction[], diagonal: readonly Direction[]): ChessGeometry["rays"] => [
  ...orthogonal.map(direction => ({ direction, attacker: rook })),
  ...diagonal.map(direction => ({ direction, attacker: bishop })),
];

function captureDirections(height: Side): readonly Direction[] {
  return [[-1, height], [1, height]];
}

const whiteCaptures = captureDirections(1);
const blackCaptures = captureDirections(-1);
const rays = rayAttacks(orthogonal, diagonal);

export function rectangularGeometry({ width, height, wrapFiles }: ChessDimensions): ChessGeometry {
  return {
    orthogonal, diagonal, compass, knightLeaps, rays,
    reach: Math.max(width, height) - 1,
    offset: wrapFiles
      ? (square, dx, dy) => gridIndex(((square % width + dx) % width + width) % width, Math.floor(square / width) + dy, width, height)
      : (square, dx, dy) => gridOffset(square, dx, dy, width, height),
    pawnCaptures: side => side === 1 ? whiteCaptures : blackCaptures,
    pawnStart: (square, side) => height >= 5 && Math.floor(square / width) === (side === 1 ? 1 : height - 2),
    cellColor: square => (square % width + Math.floor(square / width)) % 2,
  };
}
