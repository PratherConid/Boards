export type Direction = readonly [number, number];
export const orthogonal: readonly Direction[] = [[1, 0], [-1, 0], [0, 1], [0, -1]];
export const diagonal: readonly Direction[] = [[1, 1], [1, -1], [-1, 1], [-1, -1]];
export const compass: readonly Direction[] = [...orthogonal, ...diagonal];

export function gridIndex(x: number, y: number, width: number, height: number): number | undefined {
  return x >= 0 && x < width && y >= 0 && y < height ? y * width + x : undefined;
}

export function gridOffset(index: number, dx: number, dy: number, width: number, height = width): number | undefined {
  return gridIndex(index % width + dx, Math.floor(index / width) + dy, width, height);
}
