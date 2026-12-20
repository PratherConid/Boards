import { engineRules } from "../../engine/adapter.js";
import type { GoConfig } from "./config.js";

export interface GoView {
  readonly captures: readonly number[];
  /** Stone number at each owned empty vertex, zero elsewhere. */
  readonly territory: readonly number[];
  /** Indexed by color, regardless of the scoring rule. */
  readonly counts: readonly { readonly stones: number; readonly territory: number }[];
  /** Cumulative placements by color and seat, including stones since captured. */
  readonly placements: readonly (readonly number[])[];
  readonly totals: readonly number[];
  /** Whether each color has a legal placement anywhere on this turn. */
  readonly playable: readonly boolean[];
}

export function goRules(rules: GoConfig) {
  return engineRules({ game: "go", rules });
}
