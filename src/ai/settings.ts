import { supports } from "./evaluators.js";
import type { AvailableEvaluator, EngineSettings } from "./types.js";

export const onlineVisitLimit = 512;
export const localVisitLimit = 100_000;

export const defaultVisits = 96;

export function readEngine(input: unknown, available?: readonly AvailableEvaluator[], maxVisits = localVisitLimit): EngineSettings {
  const { visits, evaluator, checkpointId, temperature = 0 } = (input ?? {}) as Partial<EngineSettings>;
  if (typeof visits !== "number" || !Number.isSafeInteger(visits) || visits < 1 || visits > maxVisits) {
    throw new Error(`Choose a search budget of 1 to ${maxVisits} visits.`);
  }
  if (typeof evaluator !== "string" || !evaluator || (checkpointId !== undefined && (typeof checkpointId !== "string" || !checkpointId))
      || (available && !supports(available, { evaluator, checkpointId }))) {
    throw new Error("The selected evaluator is unavailable for this game.");
  }
  if (typeof temperature !== "number" || !Number.isFinite(temperature) || temperature < 0) {
    throw new Error("Temperature must be a finite nonnegative number.");
  }
  return { visits, evaluator, ...(checkpointId && { checkpointId }), temperature };
}
