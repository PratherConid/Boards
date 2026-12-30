import { goScoring } from "#engine";
import type { ColorScoring, GoScoringMethod, GoScoringRequest } from "../../core/views.generated.js";
import { readReply } from "../../engine/transport.js";
import type { GoOptions, GoRuleSettings } from "./config.js";

export type ScoringMethod = GoScoringMethod;

function table(request: GoScoringRequest): readonly ColorScoring[] {
  return readReply(goScoring(JSON.stringify(request)));
}

export function colorScoring(method: ScoringMethod, owners: readonly boolean[]): ColorScoring {
  return table({ method, seatCount: owners.length, owners: [owners] })[0];
}

/** Only the resulting coefficients belong to the game. */
export function generateScoring(
  rules: GoRuleSettings, owners: GoScoringRequest["owners"], method: ScoringMethod,
): GoOptions {
  if (owners.length !== rules.stones.length) throw new Error("Supply one ownership row per stone color.");
  const scoring = table({ method, seatCount: rules.seatCount, owners });
  return { ...rules, scoring };
}
