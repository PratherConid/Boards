import type { GridDimensions } from "../../core/grid.js";
import { engineRules } from "../../engine/adapter.js";

export interface OthelloGameConfig {
  readonly game: "othello";
  readonly dimensions?: GridDimensions;
}

export function othelloRules(dimensions?: GridDimensions) {
  return engineRules({ game: "othello", dimensions });
}
