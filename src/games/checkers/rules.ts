import type { GridDimensions } from "../../core/grid.js";
import { engineRules } from "../../engine/adapter.js";

export type CheckersVariant = "english" | "international";

export interface CheckersGameConfig {
  readonly game: "checkers";
  readonly variant?: CheckersVariant;
  readonly dimensions?: GridDimensions;
  readonly setup?: readonly number[];
  readonly side?: 1 | -1;
}

export function checkersRules(options: Omit<CheckersGameConfig, "game"> = {}) {
  return engineRules({ ...options, game: "checkers" });
}
