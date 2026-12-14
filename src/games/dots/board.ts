import type { GraphDefinition } from "../../core/board.js";
import { compileClegBoard, selectClegFaces } from "../../core/cleg/index.js";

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
