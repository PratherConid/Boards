import { uniformIndex, type RandomIndex } from "../core/chance.js";
import { recordKey } from "../core/record.js";
import { isExternalEngine } from "./external-settings.js";
import type { Analysis, EngineReport } from "./protocol.js";
import type { EngineSettings } from "./types.js";

/** Keep reuse and move selection together. Temperature changes the draw
 * from a completed search, so it is deliberately absent from the key. */
export function analysisIdentity(settings: EngineSettings, report?: Analysis) {
  if (isExternalEngine(settings)) return recordKey(settings);
  if (settings.algorithm !== "mcts") return;
  // A time-limited result may fall short of the requested budget.
  if (report && report.visits - report.reusedVisits < settings.visits) return;
  return [settings.algorithm, settings.evaluator, settings.checkpointId, settings.visits, settings.puct && recordKey(settings.puct),
    settings.searchUtility && recordKey(settings.searchUtility)];
}

/** Automated moves can have an explicit fallback after repeated retries.
 * Review still reports every legal action, ranked by search alone. */
export function engineMove(report: EngineReport, settings: EngineSettings, random: RandomIndex = uniformIndex) {
  if ("choice" in report) return report.choice.move;
  if (settings.algorithm !== "mcts" || !("policy" in report)) throw new Error("This algorithm must return a complete move.");
  if (report.recovery) return report.recovery.move;
  const { temperature } = settings;
  const best = report.candidates[0];
  if (!temperature || best.winsNow || report.candidates.length === 1) return best.move;
  // Scale before exponentiation so very low temperatures cannot overflow.
  // Sample complete moves, after combining equivalent selection orders.
  const weights = report.candidates.map(c => (c.visits / best.visits) ** (1 / temperature));
  let draw = random(2 ** 32) / 2 ** 32 * weights.reduce((sum, n) => sum + n, 0);
  for (const [i, weight] of weights.entries()) {
    draw -= weight;
    if (draw < 0) return report.candidates[i].move;
  }
  return best.move;
}
