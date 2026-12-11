import { fileLabel, type EmbeddedGraph, type Vertex } from "./board.js";

function validateDimensions(dimensions: readonly number[]) {
  if (!dimensions.length || dimensions.some(size => !Number.isInteger(size) || size < 1)
      || dimensions.reduce((count, size) => count * size, 1) > 16384) {
    throw new Error("This board needs positive dimensions and at most 16,384 vertices.");
  }
}

export function hexBoard(width: number, height: number): EmbeddedGraph {
  validateDimensions([width, height]);
  const vertices: Vertex[] = [];
  const edges: [number, number][] = [];
  for (let row = 0; row < height; row++) {
    for (let column = 0; column < width; column++) {
      const vertex = vertices.length;
      vertices.push({ label: `${fileLabel(column)}${row + 1}`, position: [column + row / 2, row * Math.sqrt(3) / 2] });
      if (column > 0) edges.push([vertex - 1, vertex]);
      if (row > 0) {
        edges.push([vertex - width, vertex]);
        if (column + 1 < width) edges.push([vertex - width + 1, vertex]);
      }
    }
  }
  return { vertices, edges };
}
