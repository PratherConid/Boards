import { graph, type GraphDefinition } from "../../core/board.js";
import { selectClegFaces } from "../../core/cleg/faces.js";
import { compileClegBoard } from "../../core/cleg/index.js";

export interface DotsConfig {
  readonly board: GraphDefinition;
  readonly faces: readonly (readonly number[])[];
}

export type DotsGameConfig = { readonly game: "dots" } & (DotsConfig | { board?: never; faces?: never });
export const dotsDefaults = { preset: "rect_5_5", source: "rectB(5, 5);", selector: "(all quad)" } as const;

export function resolveDotsConfig(config: DotsGameConfig): DotsConfig {
  if ("columns" in config || "rows" in config) throw new Error("Use a board and faces instead of box dimensions.");
  if ("board" in config || "faces" in config) {
    if (!config.board || !config.faces) throw new Error("Supply both a board and faces.");
    return { board: config.board, faces: config.faces };
  }
  const board = compileClegBoard(dotsDefaults.source);
  return { board, faces: selectClegFaces(board, dotsDefaults.selector, 0) };
}

export const edgeKey = (first: number, second: number): string =>
  first < second ? `${first}/${second}` : `${second}/${first}`;

export function dotsBoard(config: DotsConfig) {
  const board = graph(config.board);
  const boundaries = config.faces;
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
