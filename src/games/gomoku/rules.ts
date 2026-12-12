import { engineRules } from "../../engine/adapter.js";

export type GomokuVariant = "freestyle" | "exact" | "swap2";

export interface GomokuGameConfig {
  readonly game: "gomoku";
  readonly variant?: GomokuVariant;
  readonly size?: number;
  readonly winLength?: number;
}

export const gomokuDefaults = { variant: "freestyle", size: 15, winLength: 5 } as const;

export function gomokuRules(
  variant: GomokuVariant = gomokuDefaults.variant,
  width: number = gomokuDefaults.size,
  winLength: number = gomokuDefaults.winLength,
) {
  return engineRules({ game: "gomoku", variant, size: width, winLength });
}
