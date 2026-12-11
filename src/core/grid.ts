import { maxBoardVertices, type EmbeddedGraph } from "./board.js";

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

/** Format zero-based coordinates as grid labels such as A1 or AA12. */
export function gridLabel(column: number, row: number): string {
  let label = "";
  for (let value = column + 1; value > 0; value = Math.floor((value - 1) / 26)) {
    label = String.fromCharCode(65 + (value - 1) % 26) + label;
  }
  return label + (row + 1);
}

/** Recognize a unit-spaced rectangular layout in row-major order, independent of its edges. */
export function rectangularDimensions({ vertices }: Pick<EmbeddedGraph, "vertices">): readonly [number, number] | undefined {
  if (!vertices.length) return undefined;
  const [originX, originY, ...remaining] = vertices[0].position;
  if (originY === undefined) return undefined;
  let width = 1;
  while (vertices[width]?.position[1] === originY) width++;
  const height = vertices.length / width;
  if (!Number.isInteger(height) || !vertices.every(({ position: [x, y, ...extra] }, id) =>
    Math.abs(x - originX - id % width) < 1e-8 && Math.abs(y - originY - Math.floor(id / width)) < 1e-8
    && extra.every((value, axis) => value === remaining[axis]))) return undefined;
  return [width, height];
}
