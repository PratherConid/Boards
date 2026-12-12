import type { EmbeddedGraph } from "./board.js";

export interface GridDimensions {
  readonly width: number;
  readonly height: number;
}

export function gridIndex(x: number, y: number, width: number, height: number): number | undefined {
  return x >= 0 && x < width && y >= 0 && y < height ? y * width + x : undefined;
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
