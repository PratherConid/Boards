import type { CheckersGameConfig, CheckersVariant } from "./rules.js";

export function startCheckers(variant?: string): CheckersGameConfig {
  return { game: "checkers", ...(variant && { variant: variant as CheckersVariant }) };
}
