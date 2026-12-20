import { engineRules } from "../../engine/adapter.js";

export type GomokuVariant = "freestyle" | "exact" | "swap2";

export interface GomokuGameConfig {
  readonly game: "gomoku";
  readonly variant?: GomokuVariant;
  readonly size?: number;
  readonly winLength?: number;
}

export function gomokuRules(variant?: GomokuVariant, size?: number, winLength?: number) {
  return engineRules({ game: "gomoku", variant, size, winLength });
}
