import type { EmbeddedGraph } from "../board.js";
import { gridLabel, rectangularDimensions } from "../grid.js";
import { buildBoardFromCleg } from "./runtime/clegEval.js";
import { parseCleg } from "./runtime/clegParser.js";

/** Evaluates a board program and preserves the evaluator's vertex ordering. */
export function compileClegBoard(source: string, seed: number | null = 0): EmbeddedGraph {
  if (source.length > 128 * 1024) throw new Error("A Cleg program can contain at most 131,072 characters.");
  if (seed !== null && (!Number.isInteger(seed) || seed < 0 || seed >= 2 ** 32)) {
    throw new Error("A Cleg board seed must be an unsigned 32-bit integer.");
  }
  const { emb, adlist } = buildBoardFromCleg(parseCleg(source), seed);
  if (!adlist.length) throw new Error("A board needs at least one vertex.");
  const vertices = emb.pos.map((coords, id) => {
    const angle = id * 2 * Math.PI / adlist.length;
    const position = coords.length ? coords : [Math.cos(angle), Math.sin(angle)];
    if (!position.every(Number.isFinite)) throw new Error("Cleg produced nonfinite vertex coordinates.");
    return { label: `V${id + 1}`, position };
  });
  const size = rectangularDimensions({ vertices });
  if (size) {
    const [width] = size;
    for (const [id, vertex] of vertices.entries()) {
      vertex.label = gridLabel(id % width, Math.floor(id / width));
    }
  }
  const edges = adlist.flatMap((neighbors, first) =>
    neighbors.filter(second => second > first).map(second => [first, second] as const));
  return { vertices, edges };
}
