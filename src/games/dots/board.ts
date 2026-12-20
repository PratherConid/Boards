import type { EmbeddedGraph, GraphDefinition, VertexIndex } from "../../core/board.js";

export interface DotsView {
  readonly decoration: {
    readonly edgeColors: readonly (number | null)[];
    readonly faces: readonly { readonly vertices: readonly VertexIndex[]; readonly color: number }[];
  };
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
