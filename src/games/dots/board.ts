import type { EmbeddedGraph, GraphDefinition } from "../../core/board.js";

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
