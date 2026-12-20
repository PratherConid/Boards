import { uniformIndex } from "../core/chance.js";
import { sameRoot, type SearchOperation, type SearchRequest, type SearchRoot } from "../ai/protocol.js";
import type { AlgorithmId, EngineSettings } from "../ai/types.js";
import { millisecondsLeft } from "./clock.js";
import type { MatchSession } from "./session.js";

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
  const status = game.status(node);
  if (status.kind !== "decision") throw new Error("Choose a playable position for the engine.");
  return { match, revision, node, actor: status.actor, prefix: [...prefix] };
}

export function requestSearch<Id extends AlgorithmId>(match: string, session: MatchSession, node: number,
  settings: EngineSettings<Id>, prefix: readonly number[] = [],
  operation: SearchOperation = "review", playAt?: number): SearchRequest<Id> {
  const { game, config } = session;
  return {
    operation, stopAt: operation === "play" ? moveDeadline(session, node, playAt) : undefined,
    root: searchRoot(match, session, node, prefix),
    config, line: game.lineTo(node), settings, seed: uniformIndex(2 ** 32),
  };
}

/** Call immediately before submission, even if the worker was already cancelled. */
export function currentRoot(root: SearchRoot, match: string, session: MatchSession, node = session.head,
  prefix: readonly number[] = []): boolean {
  if (root.match !== match || root.revision !== session.revision || node !== root.node
    || node >= session.game.size) return false;
  const status = session.game.status(node);
  return status.kind === "decision" && sameRoot(root, { match, revision: session.revision, node, actor: status.actor, prefix });
}
