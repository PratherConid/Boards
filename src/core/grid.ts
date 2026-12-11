import { maxBoardVertices } from "./board.js";

export interface GridDimensions {
  readonly width: number;
  readonly height: number;
}

export type Direction = readonly [number, number];
export const orthogonal: readonly Direction[] = [[1, 0], [-1, 0], [0, 1], [0, -1]];
export const diagonal: readonly Direction[] = [[1, 1], [1, -1], [-1, 1], [-1, -1]];
export const compass: readonly Direction[] = [...orthogonal, ...diagonal];

export function checkGridDimensions(size: GridDimensions, minimumHeight: number): void {
  if (!size || !Number.isSafeInteger(size.width) || !Number.isSafeInteger(size.height)
      || size.width < 2 || size.height < minimumHeight) {
    throw new Error(`Choose a whole-number board width of at least 2 and height of at least ${minimumHeight}.`);
  }
  if (size.width * size.height > maxBoardVertices) {
    throw new Error(`Choose a board with at most ${maxBoardVertices.toLocaleString("en-US")} squares.`);
  }
}

export function gridIndex(x: number, y: number, width: number, height: number): number | undefined {
  return x >= 0 && x < width && y >= 0 && y < height ? y * width + x : undefined;
}

export function gridOffset(index: number, dx: number, dy: number, width: number, height = width): number | undefined {
  return gridIndex(index % width + dx, Math.floor(index / width) + dy, width, height);
}
