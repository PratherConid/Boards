import { graph, rectangularBoard, type GraphDefinition } from "../../core/board.js";

export interface DotsConfig {
  readonly columns?: number;
  readonly rows?: number;
  readonly board?: GraphDefinition;
  readonly faces?: readonly (readonly number[])[];
}

export type DotsGameConfig = { readonly game: "dots" } & DotsConfig;
export const dotsDefaults = { columns: 4, rows: 4 } as const;

export const edgeKey = (first: number, second: number): string =>
  first < second ? `${first}/${second}` : `${second}/${first}`;

function gridFaces(columns: number, rows: number): number[][] {
  const faces: number[][] = [];
  const stride = columns + 1;
  for (let row = 0; row < rows; row++) {
    for (let column = 0; column < columns; column++) {
      const base = row * stride + column;
      faces.push([base, base + 1, base + 1 + stride, base + stride]);
    }
  }
  return faces;
}

export function dotsBoard(config: DotsConfig) {
  const { columns = dotsDefaults.columns, rows = dotsDefaults.rows } = config;
  if (!config.board && ![columns, rows].every(size => Number.isInteger(size) && size >= 1 && size <= 12)) {
    throw new Error("Choose one to twelve boxes along each side.");
  }
  const board = graph(config.board ?? rectangularBoard(columns + 1, rows + 1));
  const boundaries = config.board ? config.faces : gridFaces(columns, rows);
  if (!Array.isArray(boundaries) || !boundaries.length) throw new Error("A custom board needs at least one face.");
  const index = new Map(board.edges.map(([a, b], id) => [edgeKey(a, b), id]));
  const edgeFaces: number[][] = board.edges.map(() => []);
  const distinct = new Set<string>();
  const faces = boundaries.map((vertices, face) => {
    if (!Array.isArray(vertices) || vertices.length < 3 || new Set(vertices).size !== vertices.length
        || vertices.some(at => !Number.isSafeInteger(at) || !board.vertices[at])) {
      throw new Error("Each face needs at least three distinct board vertices.");
    }
    const edges = vertices.map((at, i) => {
      const edge = index.get(edgeKey(at, vertices[(i + 1) % vertices.length]));
      if (edge === undefined) throw new Error("Consecutive face vertices must be joined by edges.");
      edgeFaces[edge].push(face);
      return edge;
    });
    const key = [...edges].sort((a, b) => a - b).join(",");
    if (distinct.has(key)) throw new Error("Face boundaries must be distinct.");
    distinct.add(key);
    return { vertices: [...vertices], edges };
  });
  return { board, faces, edgeFaces, edge: (a: number, b: number) => index.get(edgeKey(a, b)) };
}
