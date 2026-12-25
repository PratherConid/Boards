import type { RecordEvent } from "../core/game-tree.js";
import type { MoveChoice } from "../core/move.js";
import type { GameRequest } from "../games/catalog.js";
import type { ExternalId } from "./external.js";
import type { AlgorithmId, Checkpoint, EngineSettings } from "./types.js";

export interface SearchRoot {
  readonly match: string;
  readonly revision: number;
  readonly node: number;
  readonly actor: number;
  readonly prefix: readonly number[];
}

export type SearchOperation = "play" | "review" | "continuous";

export interface SearchRequest<Id extends AlgorithmId = AlgorithmId> {
  readonly root: SearchRoot;
  readonly config: GameRequest;
  readonly line: readonly RecordEvent[];
  readonly settings: EngineSettings<Id>;
  readonly seed: number;
  /** Intent belongs to a request. A review never commits a move. */
  readonly operation: SearchOperation;
  /** Host-local wall clock deadline for a live move. Never part of a saved seat. */
  readonly stopAt?: number;
  /** Supplied by the executing host. Never part of seat settings or a match record. */
  readonly checkpoint?: Checkpoint;
  readonly includeOwnership?: boolean;
}

export interface SearchScore {
  readonly unit: "centipawns" | "mate";
  readonly value: number;
  readonly bound?: "lower" | "upper";
}

/** Position and move estimates use the root actor's perspective. Missing
 * measurements stay absent, including when an engine only selects a move. */
export interface Estimates {
  readonly depth?: number;
  readonly nodes?: number;
  readonly score?: SearchScore;
  readonly visits?: number;
  readonly winrate?: number;
  readonly scoreLead?: number;
  readonly scoreStdev?: number;
}

export interface EvaluatedMove extends MoveChoice, Estimates {
  readonly prior?: number;
  readonly pv?: readonly string[];
}

export interface Evaluation extends Estimates {
  readonly candidates: readonly EvaluatedMove[];
  readonly ownership?: Ownership;
}

export type ReportProgress = (update: Evaluation) => void;

/** Native estimates use fixed seat order. Scores are final points in game units. */
interface SeatEstimates {
  readonly values: readonly number[];
  readonly scores?: readonly number[];
}

export interface Candidate extends EvaluatedMove, SeatEstimates {
  readonly winsNow: boolean;
  readonly visits: number;
}

export interface Ownership {
  readonly samples?: number;
  readonly points: readonly (readonly [color: number, fraction: number] | null)[];
}

/** Native MCTS also supplies a complete policy from which Boards can sample. */
export interface Analysis extends Evaluation, SeatEstimates {
  readonly recovery?: MoveChoice;
  readonly visits: number;
  readonly reusedVisits: number;
  readonly nodes: number;
  readonly candidates: readonly Candidate[];
  readonly line: readonly (MoveChoice & { readonly actor: number; readonly visits: number })[];
  readonly policy: readonly { readonly action: number; readonly visits: number; readonly prior: number }[];
}

/** An algorithm can return a complete choice without reporting search statistics. */
export interface ChosenMove {
  readonly choice: MoveChoice;
  readonly sampled?: boolean;
  readonly evaluation?: Evaluation;
}

export interface Review {
  readonly evaluation: Evaluation;
}

/** A continuous review can finish without choosing a move. Only a native
 * policy can be reused to select a different move after a cache lookup. */
export type EngineReport<Id extends AlgorithmId = AlgorithmId> =
  Id extends "mcts" ? Analysis : Id extends ExternalId ? ChosenMove | Review : ChosenMove;

export function hasPolicy(report: Evaluation | EngineReport): report is Analysis {
  return "policy" in report;
}

export function evaluationOf(report: EngineReport) {
  return hasPolicy(report) ? report : report.evaluation;
}

export function describeChoice(report: ChosenMove) {
  return (report.sampled ? "Sampled move · " : "Selected move · ") + report.choice.label;
}

export type Response = { root: SearchRoot } &
  ({ report: EngineReport; resident: readonly string[] } | { progress: Evaluation } | { error: string });

export function sameRoot(a: SearchRoot, b: SearchRoot): boolean {
  return a.match === b.match && a.revision === b.revision && a.node === b.node && a.actor === b.actor
    && a.prefix.length === b.prefix.length && a.prefix.every((action, i) => action === b.prefix[i]);
}
