import { uniformIndex, type RandomIndex } from "../core/chance.js";
import { sameRoot, type EngineReport, type SearchRequest, type SearchRoot } from "../ai/protocol.js";
import type { EngineSettings } from "../ai/types.js";
import { readEngine } from "../ai/settings.js";
import { millisecondsLeft } from "./clock.js";
import type { MatchSession } from "./session.js";

/** Automated moves can have an explicit fallback after repeated retries.
 * Review still reports every legal action, ranked by search alone. */
export function engineMove(report: EngineReport, temperature = 0, random: RandomIndex = uniformIndex) {
  if ("sample" in report) return report.sample.move;
  if (report.recovery) return report.recovery.move;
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

/** Spend a share of the remaining clock plus most of the increment. Leave
 * time for later turns and the round trip, even on very short clocks. */
function moveDeadline(session: MatchSession, node: number, now?: number) {
  const { clock, head } = session;
  if (now === undefined || node !== head || !clock?.running) return;
  const left = millisecondsLeft(clock, clock.running.seat, now);
  const budget = Math.min(left / 2, left / 30 + 0.8 * clock.incrementMs);
  return Date.now() + Math.floor(budget);
}

export function searchRoot(match: string, session: MatchSession, node: number, prefix: readonly number[]): SearchRoot {
  const { game, revision } = session;
  const actor = game.actor(node);
  if (actor === null || !game.isDecision(node)) throw new Error("Choose a playable position for the engine.");
  return { match, revision, node, actor, prefix: [...prefix] };
}

export function requestSearch(match: string, session: MatchSession, node: number, settings: EngineSettings,
  prefix: readonly number[] = [], playAt?: number): SearchRequest {
  const { game, config } = session;
  return {
    stopAt: moveDeadline(session, node, playAt),
    root: searchRoot(match, session, node, prefix),
    config, line: game.lineTo(node), settings: readEngine(settings), seed: uniformIndex(2 ** 32),
  };
}

/** Call immediately before submission, even if the worker was already cancelled. */
export function currentRoot(root: SearchRoot, match: string, session: MatchSession, node = session.head,
  prefix: readonly number[] = []): boolean {
  if (root.match !== match || root.revision !== session.revision || node !== root.node
    || node >= session.game.size || !session.game.isDecision(node)) return false;
  return sameRoot(root, { match, revision: session.revision, node, actor: session.game.actor(node)!, prefix });
}
