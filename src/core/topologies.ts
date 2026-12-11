import { maxBoardVertices, type EmbeddedGraph, type Vertex } from "./board.js";
import { gridLabel } from "./grid.js";

function validateDimensions(dimensions: readonly number[]) {
  if (!dimensions.length || dimensions.some(size => !Number.isInteger(size) || size < 1)
      || dimensions.reduce((count, size) => count * size, 1) > maxBoardVertices) {
    throw new Error("This board needs positive dimensions and at most 16,384 vertices.");
  }
}

export function rectangularBoard(
  width: number, height: number, { wrapX = false, wrapY = false }: { wrapX?: boolean; wrapY?: boolean } = {},
): EmbeddedGraph {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) {
    throw new Error("Board width and height must be positive integers.");
  }
  const vertices: Vertex[] = [];
  const edges: [number, number][] = [];
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const vertex = y * width + x;
      vertices.push({ label: gridLabel(x, y), position: [x, y] });
      if (x > 0) edges.push([vertex - 1, vertex]);
      if (y > 0) edges.push([vertex - width, vertex]);
      if (wrapX && x === width - 1 && width > 2) edges.push([vertex - x, vertex]);
      if (wrapY && y === height - 1 && height > 2) edges.push([x, vertex]);
    }
  }
  return { vertices, edges };
}

export function hexBoard(width: number, height: number): EmbeddedGraph {
  validateDimensions([width, height]);
  const vertices: Vertex[] = [];
  const edges: [number, number][] = [];
  for (let row = 0; row < height; row++) {
    for (let column = 0; column < width; column++) {
      const vertex = vertices.length;
      vertices.push({ label: gridLabel(column, row), position: [column + row / 2, row * Math.sqrt(3) / 2] });
      if (column > 0) edges.push([vertex - 1, vertex]);
      if (row > 0) {
        edges.push([vertex - width, vertex]);
        if (column + 1 < width) edges.push([vertex - width + 1, vertex]);
      }
    }
  }
  return { vertices, edges };
}
