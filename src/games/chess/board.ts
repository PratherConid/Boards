import type { EmbeddedGraph } from "../../core/board.js";
import { compileClegBoard } from "../../core/cleg/index.js";
import type { GridDimensions } from "../../core/grid.js";

export type ChessLayout =
  | { variant: "rectangular" | "cylinder"; dimensions: GridDimensions }
  | { variant: "hexagonal"; size: number }
  | { variant: "graph"; board: EmbeddedGraph };

/** Cleg produces sorted, unique undirected edges. Check the entire topology
 * before adopting the corresponding chess coordinates and tile layout. */
export function chessLayout(board: EmbeddedGraph): ChessLayout {
  const { vertices, edges } = board;
  const n = vertices.length;
  const first: number[] = [];
  for (const [a, b] of edges) {
    if (a !== 0) break;
    first.push(b);
  }
  const matches = (source: string) => {
    const reference = compileClegBoard(source);
    return reference.vertices.length === n && reference.edges.length === edges.length
      && edges.every(([a, b], i) => reference.edges[i][0] === a && reference.edges[i][1] === b);
  };
  if (first.length === 2 && first[0] === 1) {
    const width = first[1], height = n / width;
    if (Number.isInteger(height) && edges.length === 2 * n - width - height && matches(`rectB(${width}, ${height});`)) {
      return { variant: "rectangular", dimensions: { width, height } };
    }
  }
  if (first.length === 3 && first[0] === 1) {
    // trihexB takes a radius. Chess counts the cells on one edge.
    const radius = (Math.sqrt(12 * n - 3) - 3) / 6;
    if (Number.isInteger(radius) && radius >= 1 && edges.length === 9 * radius * radius + 3 * radius
        && matches(`trihexB(${radius});`)) {
      return { variant: "hexagonal", size: radius + 1 };
    }
    // Both Cartesian product orders give the same chess cylinder.
    const width = 2 * n - edges.length, height = n / width;
    if (width >= 3 && height >= 2 && Number.isInteger(height)
        && (matches(`prod(lineB(${height}), regpolyB(${width}));`)
          || matches(`prod(regpolyB(${width}), lineB(${height}));`))) {
      return { variant: "cylinder", dimensions: { width, height } };
    }
  }
  return { variant: "graph", board };
}

export type ChessBoard = ChessLayout | { variant: "standard" };

export function chessBoard(graph: EmbeddedGraph): ChessBoard {
  const layout = chessLayout(graph);
  return layout.variant === "rectangular" && layout.dimensions.width === 8 && layout.dimensions.height === 8
    ? { variant: "standard" } : layout;
}
