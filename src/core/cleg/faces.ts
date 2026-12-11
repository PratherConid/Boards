import type { EmbeddedGraph, VertexId } from "../board.js";
import { withinClegBudget } from "./runtime/limits.js";
import { ClegRandom } from "./runtime/random.js";
import { parseSelector } from "./runtime/selectors/parse.js";
import { selectQuad, selectTriangle } from "./runtime/selectors/evaluate.js";
import { zeroAdj } from "./runtime/topology.js";
import { simpType } from "./runtime/types.js";

/** Resolves a Cleg selector to ordered boundaries on an already constructed board. */
export function selectClegFaces(
  board: EmbeddedGraph, source: string, seed: number,
): readonly (readonly VertexId[])[] {
  if (source.length > 128 * 1024) throw new Error("A Cleg shape selector can contain at most 131,072 characters.");
  const selector = parseSelector(source);
  if (selector.type !== "quad" && selector.type !== simpType(2)) {
    throw new Error("Enter a triangle or quad selector.");
  }
  return withinClegBudget(() => {
    const adjacency = zeroAdj(board.vertices.length);
    for (const [first, second] of board.edges) adjacency[first][second] = adjacency[second][first] = 1;
    const positions = board.vertices.map(({ position }) => [...position]);
    const random = new ClegRandom(seed);
    return selector.type === "quad"
      ? selectQuad(adjacency, positions, selector, random).map(({ n1, n2, n3, n4 }) => [n1, n2, n3, n4])
      : selectTriangle(adjacency, positions, selector, random).map(({ nodes }) => nodes);
  });
}
