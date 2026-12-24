import type { BoardView } from "../../core/rules.js";
import type { GoScoringView } from "../../core/views.generated.js";
import { engineRules } from "../../engine/adapter.js";
import type { GoConfig } from "./config.js";

export function goRules(rules: GoConfig) {
  return engineRules({ game: "go", rules });
}

/** These two games share the capture totals and the ownership display. */
export function goScoring(position: BoardView): GoScoringView | undefined {
  if (position.game === "go" || position.game === "quantum-go") return position.details;
}

/** The seat roster reports actual removals, independent of their point value. */
export function goCaptureTotals(position: BoardView): number[] | undefined {
  const counts = goScoring(position)?.captures;
  return counts?.[0].map((_, seat) => counts.reduce((n, row) => n + row[seat], 0));
}
