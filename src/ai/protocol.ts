import { uniformIndex } from "../core/chance.js";
import type { RecordEvent } from "../core/game-tree.js";
import type { MoveChoice } from "../core/move.js";
import type { GameConfig } from "../games/catalog.js";
import { millisecondsLeft } from "../match/clock.js";
import type { MatchSession } from "../match/session.js";

export const onlineVisitLimit = 512;
export const localVisitLimit = 100_000;

export type SeatEngines = readonly (EngineSettings | null)[];

export interface EngineSettings {
  readonly visits: number;
  readonly model: "heuristic" | "neural";
}

export function defaultEngine(info: { trainedModel?: string }): EngineSettings {
  return { visits: 96, model: info.trainedModel ? "neural" : "heuristic" };
}

export function readEngine(input: unknown, info: { trainedModel?: string }, maxVisits = localVisitLimit): EngineSettings {
  const { visits, model } = (input ?? {}) as Partial<EngineSettings>;
  if (typeof visits !== "number" || !Number.isSafeInteger(visits) || visits < 1 || visits > maxVisits) {
    throw new Error(`Choose a search budget of 1 to ${maxVisits} visits.`);
  }
  if (model !== "heuristic" && !(model === "neural" && info.trainedModel)) {
    throw new Error("The selected evaluator is unavailable for this game.");
  }
  return { visits, model };
}

export interface SearchRoot {
  readonly match: string;
  readonly revision: number;
  readonly node: number;
  readonly actor: number;
  readonly prefix: readonly number[];
}

export interface SearchRequest {
  readonly root: SearchRoot;
  readonly config: GameConfig;
  readonly line: readonly RecordEvent[];
  readonly settings: EngineSettings;
  readonly seed: number;
  /** Host-local wall clock deadline for a live move. Never part of a saved seat. */
  readonly stopAt?: number;
  /** Local experiments may replace a bundled checkpoint. */
  readonly checkpoint?: object;
  readonly includeOwnership?: boolean;
}

export interface Candidate extends MoveChoice {
  readonly winsNow: boolean;
  readonly visits: number;
  readonly values: readonly number[];
}

export interface Ownership {
  readonly samples: number;
  readonly points: readonly (readonly [color: number, fraction: number] | null)[];
}

export interface Analysis {
  readonly ownership?: Ownership;
  readonly recovery?: MoveChoice;
  readonly visits: number;
  readonly reusedVisits: number;
  readonly nodes: number;
  readonly values: readonly number[];
  readonly candidates: readonly Candidate[];
  readonly line: readonly (MoveChoice & { readonly actor: number; readonly visits: number })[];
  readonly policy: readonly { readonly action: number; readonly visits: number; readonly prior: number }[];
}

/** Automated moves can have an explicit fallback after repeated retries.
 * Review still reports every legal action, ranked by search alone. */
export function engineMove(report: Analysis) {
  return (report.recovery ?? report.candidates[0]).move;
}

export type Response = { root: SearchRoot; analysis: Analysis } | { root: SearchRoot; error: string };

/** Spend a share of the remaining clock plus most of the increment. Leave
 * time for later turns and the round trip, even on very short clocks. */
function moveDeadline(session: MatchSession, node: number, now?: number) {
  const { clock, head } = session;
  if (now === undefined || node !== head || !clock?.running) return;
  const left = millisecondsLeft(clock, clock.running.seat, now);
  const budget = Math.min(left / 2, left / 30 + 0.8 * clock.incrementMs);
  return Date.now() + Math.floor(budget);
}

export function requestSearch(match: string, session: MatchSession, node: number, settings: EngineSettings,
  prefix: readonly number[] = [], playAt?: number): SearchRequest {
  const { game, revision, config } = session;
  const actor = game.actor(node);
  if (actor === null || !game.isDecision(node)) throw new Error("Choose a playable position for the engine.");
  return {
    stopAt: moveDeadline(session, node, playAt),
    root: { match, revision, node, actor, prefix: [...prefix] },
    config, line: game.lineTo(node), settings: readEngine(settings, game.info), seed: uniformIndex(2 ** 32),
  };
}

export function sameRoot(a: SearchRoot, b: SearchRoot): boolean {
  return a.match === b.match && a.revision === b.revision && a.node === b.node && a.actor === b.actor
    && a.prefix.length === b.prefix.length && a.prefix.every((action, i) => action === b.prefix[i]);
}

/** Call immediately before submission, even if the worker was already cancelled. */
export function currentRoot(root: SearchRoot, match: string, session: MatchSession, node = session.head,
  prefix: readonly number[] = []): boolean {
  if (root.match !== match || root.revision !== session.revision || node !== root.node
    || node >= session.game.size || !session.game.isDecision(node)) return false;
  return sameRoot(root, { match, revision: session.revision, node, actor: session.game.actor(node)!, prefix });
}
