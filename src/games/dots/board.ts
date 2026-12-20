import type { EmbeddedGraph, GraphDefinition, VertexIndex } from "../../core/board.js";
import type { BoardView } from "../../core/rules.js";

export function claims(position: BoardView) {
  if (position.game !== "dots") throw new Error("Expected a Dots and Boxes position.");
  return position.details;
}

export function forEachClaimedEdge(
  board: EmbeddedGraph, position: BoardView, visit: (a: VertexIndex, b: VertexIndex, color: number) => void,
) {
  for (const [id, color] of claims(position).edgeColors.entries()) {
    if (color === null) continue;
    const [a, b] = board.edges[id];
    visit(a, b, color);
  }
}

export interface DotsConfig {
  readonly board: GraphDefinition;
  readonly faces: readonly (readonly number[])[];
}

export type DotsGameConfig = { readonly game: "dots" } & (DotsConfig | { board?: never; faces?: never });
export const dotsDefaults = { preset: "rect_5_5", source: "rectB(5, 5);", selector: "(all quad)" } as const;

export interface DotsDefinition {
  readonly game: "dots";
  readonly board: EmbeddedGraph;
  readonly faces: DotsConfig["faces"];
}
