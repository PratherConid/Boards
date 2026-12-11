import { fileLabel, rectangularBoard, type GraphDefinition, type Vertex } from "./board.js";

function validateDimensions(dimensions: readonly number[]) {
  if (!dimensions.length || dimensions.some(size => !Number.isInteger(size) || size < 1)
      || dimensions.reduce((count, size) => count * size, 1) > 16384) {
    throw new Error("This board needs positive dimensions and at most 16,384 vertices.");
  }
}

export function hexBoard(width: number, height: number): GraphDefinition {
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

export function diagonalGrid(width: number, height: number, period: number): GraphDefinition {
  validateDimensions([width, height]);
  if (!Number.isInteger(period) || period < 1) throw new Error("The diagonal interval must be a positive integer.");
  const board = rectangularBoard(width, height);
  const edges = [...board.edges];
  for (let row = 0; row + 1 < height; row += period) {
    for (let column = 0; column + 1 < width; column += period) {
      const base = row * width + column;
      edges.push([base, base + width + 1], [base + 1, base + width]);
    }
  }
  return { vertices: board.vertices, edges };
}

export function twistedSquareBoard(columns: number, rows: number, tileSize: number, join: "edge" | "corner" = "edge"): GraphDefinition {
  validateDimensions([columns, rows, tileSize, tileSize]);
  const glued = join === "corner";
  const tile = rectangularBoard(tileSize, tileSize);
  const tileCount = tile.vertices.length;
  const index = (column: number, row: number) => (row * columns + column) * tileCount;
  const center = (tileSize - 1) / 2;
  const span = tileSize - 1;
  const spacing = Math.SQRT2 * span + (glued ? 0 : 1);
  const shared = new Map<string, number>();
  const indices: number[] = [];
  const vertices: Vertex[] = [];
  const edges: [number, number][] = [];
  for (let row = 0; row < rows; row++) {
    for (let column = 0; column < columns; column++) {
      const base = index(column, row);
      for (const [offset, { position: [x, y] }] of tile.vertices.entries()) {
        const location = `${column * 2 * span + x - y},${row * 2 * span + x + y}`;
        let id = glued ? shared.get(location) : undefined;
        if (id === undefined) {
          id = vertices.length;
          vertices.push({ label: `V${id + 1}`, position: [
            (column - (columns - 1) / 2) * spacing + (x - y) / Math.SQRT2,
            (row - (rows - 1) / 2) * spacing + (x + y - 2 * center) / Math.SQRT2,
          ] });
          if (glued) shared.set(location, id);
        }
        indices[base + offset] = id;
      }
      for (const [a, b] of tile.edges) edges.push([indices[base + a], indices[base + b]]);
      if (!glued) {
        if (column > 0) edges.push([index(column - 1, row) + span, base + tileSize * span]);
        if (row > 0) edges.push([index(column, row - 1) + tileCount - 1, base]);
      }
    }
  }
  return { vertices, edges };
}

export function latticeBoard(dimensions: readonly number[], maxInteriorAxes = dimensions.length): GraphDefinition {
  validateDimensions(dimensions);
  if (!Number.isInteger(maxInteriorAxes) || maxInteriorAxes < 0 || dimensions.length > 6) {
    throw new Error("A lattice supports up to six dimensions and a nonnegative interior-axis limit.");
  }
  const strides: number[] = [];
  const total = dimensions.reduce((product, size) => { strides.push(product); return product * size; }, 1);
  const vertices: Vertex[] = [];
  const edges: [number, number][] = [];
  const idAt = new Map<number, number>();
  for (let flat = 0; flat < total; flat++) {
    const coordinate = dimensions.map((size, axis) => Math.floor(flat / strides[axis]) % size);
    if (coordinate.filter((c, axis) => c > 0 && c < dimensions[axis] - 1).length > maxInteriorAxes) continue;
    const id = vertices.length;
    vertices.push({ label: `V${id + 1}`, position: coordinate.map((c, axis) => c - (dimensions[axis] - 1) / 2) });
    for (const [axis, c] of coordinate.entries()) {
      if (c === 0) continue;
      const preceding = idAt.get(flat - strides[axis]);
      if (preceding !== undefined) edges.push([preceding, id]);
    }
    idAt.set(flat, id);
  }
  return { vertices, edges };
}
