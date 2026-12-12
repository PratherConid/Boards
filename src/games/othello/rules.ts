import type { GridDimensions } from "../../core/grid.js";
import { engineRules } from "../../engine/adapter.js";

export interface OthelloGameConfig {
  readonly game: "othello";
  readonly dimensions?: GridDimensions;
}

export const standardOthelloDimensions: GridDimensions = { width: 8, height: 8 };

export function othelloRules(dimensions = standardOthelloDimensions) {
  return engineRules({ game: "othello", dimensions });
}
