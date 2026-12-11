import { diagonal, gridOffset, type GridDimensions } from "../../core/grid.js";

export type CheckerSide = 1 | -1;
export const man = 1;
export const crowned = 2;

export interface CaptureStyle extends GridDimensions {
  readonly international: boolean;
}

export interface Jump {
  readonly to: number;
  readonly captured: number;
}

export interface Trail {
  readonly squares: readonly number[];
  readonly at: number;
  readonly held: bigint;
}

export function playable(square: number, width: number): boolean {
  return (square % width + Math.floor(square / width)) % 2 === 0;
}

function kingRow(square: number, side: number, { width, height }: GridDimensions): boolean {
  return Math.floor(square / width) === (side > 0 ? height - 1 : 0);
}

function directions(piece: number, backwards: boolean) {
  return backwards || Math.abs(piece) === crowned ? diagonal : diagonal.filter(([, dy]) => dy === Math.sign(piece));
}

export function quietMoves(squares: readonly number[], square: number, { width, height, international }: CaptureStyle): number[] {
  const piece = squares[square];
  const reach = international && Math.abs(piece) === crowned ? Math.min(width, height) - 1 : 1;
  const moves: number[] = [];
  for (const [dx, dy] of directions(piece, false)) {
    for (let distance = 1; distance <= reach; distance++) {
      const to = gridOffset(square, dx * distance, dy * distance, width, height);
      if (to === undefined || squares[to] !== 0) break;
      moves.push(to);
    }
  }
  return moves;
}

const bit = (at: number): bigint => 1n << BigInt(at);

export function jumps(trail: Trail, style: CaptureStyle): Jump[] {
  const { squares, at, held } = trail;
  const { width, height, international } = style;
  const piece = squares[at];
  if (!international && held && Math.abs(piece) === man && kingRow(at, piece, style)) return [];
  const flying = international && Math.abs(piece) === crowned;
  const moves: Jump[] = [];
  for (const [dx, dy] of directions(piece, international)) {
    let captured: number | undefined;
    for (let distance = 1; distance < Math.min(width, height); distance++) {
      const to = gridOffset(at, dx * distance, dy * distance, width, height);
      if (to === undefined) break;
      const occupant = squares[to];
      if (occupant !== 0) {
        if (captured !== undefined || occupant * piece > 0 || (held & bit(to))) break;
        captured = to;
      } else if (captured !== undefined) {
        moves.push({ to, captured });
        if (!flying) break;
      } else if (!flying) break;
    }
  }
  return moves;
}

export function captureStep(trail: Trail, jump: Jump, style: CaptureStyle): Trail {
  const squares = [...trail.squares];
  squares[jump.to] = squares[trail.at];
  squares[trail.at] = 0;
  if (!style.international) squares[jump.captured] = 0;
  return { at: jump.to, squares, held: trail.held | bit(jump.captured) };
}

export function finishedBoard(trail: Trail, dimensions: GridDimensions): number[] {
  const result = [...trail.squares];
  const piece = result[trail.at];
  if (Math.abs(piece) === man && kingRow(trail.at, piece, dimensions)) result[trail.at] = Math.sign(piece) * crowned;
  for (let mask = trail.held, at = 0; mask !== 0n; mask >>= 1n, at++) {
    if (mask & 1n && at !== trail.at) result[at] = 0;
  }
  return result;
}
