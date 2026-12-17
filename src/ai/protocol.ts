import { uniformIndex, type RandomIndex } from "../core/chance.js";
import type { RecordEvent } from "../core/game-tree.js";
import type { MoveChoice } from "../core/move.js";
import type { GameConfig } from "../games/catalog.js";
import { millisecondsLeft } from "../match/clock.js";
import { supports, type Selection, type AvailableEvaluator, type Checkpoint } from "./evaluators.js";
import type { MatchSession } from "../match/session.js";

export const onlineVisitLimit = 512;
export const localVisitLimit = 100_000;

export type SeatEngines = readonly (EngineStatus | null)[];

export interface EngineSettings extends Selection {
  readonly visits: number;
  readonly temperature: number;
}

/** View-only information about an online seat with a missing model. */
export interface EngineStatus extends EngineSettings {
  readonly fallbackFor?: Selection;
  readonly fallbackTurns?: number;
}

export interface EngineChoice extends EngineSettings {
  readonly host: "browser" | "server";
}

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
  /** Supplied by the executing host. Never part of seat settings or a match record. */
  readonly checkpoint?: Checkpoint;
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

/** Direct policies sample a complete choice without simulated visits or values. */
export type EngineReport = Analysis | { readonly sample: MoveChoice };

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

export type Response = { root: SearchRoot; analysis: EngineReport } | { root: SearchRoot; error: string };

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
