import type { GridDimensions } from "../../core/grid.js";
import { engineRules } from "../../engine/adapter.js";

export type CheckersVariant = "english" | "international";

export interface CheckersGameConfig {
  readonly game: "checkers";
  readonly variant?: CheckersVariant;
  readonly dimensions?: GridDimensions;
}

export const checkersPresets = {
  english: { label: "English checkers", width: 8, height: 8 },
  international: { label: "International draughts", width: 10, height: 10 },
} as const;

function resolveCheckersConfig({ variant = "english", dimensions }: CheckersGameConfig) {
  if (variant !== "english" && variant !== "international") throw new Error("Unknown checkers variant.");
  const size = dimensions === undefined ? checkersPresets[variant] : dimensions;
  if (!size) throw new Error("Missing checkers dimensions.");
  return { game: "checkers", variant, dimensions: { width: size.width, height: size.height } } as const;
}

export function checkersRules(
  setup?: readonly number[], side: 1 | -1 = 1, variant: CheckersVariant = "english", dimensions?: GridDimensions,
) {
  const resolved = resolveCheckersConfig({ game: "checkers", variant, dimensions });
  return { ...engineRules({ ...resolved, setup, side }), resolved };
}
