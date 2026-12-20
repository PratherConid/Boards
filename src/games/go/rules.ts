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
