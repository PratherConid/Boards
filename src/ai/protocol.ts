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

export interface MoveEvaluation extends Estimates {
  readonly candidates: readonly EvaluatedMove[];
  readonly ownership?: Ownership;
}

export type Evaluation = MoveEvaluation | Analysis;
export type ReportProgress = (update: Evaluation) => void;

export interface EvaluatedAction {
  readonly action: number;
  readonly label: string;
  readonly prior: number;
  readonly visits: number;
  readonly winsNow: boolean;
  readonly values?: readonly number[];
  readonly scores?: readonly number[];
}

export interface Ownership {
  readonly samples?: number;
  readonly points: readonly (readonly [color: number, fraction: number] | null)[];
}

/** Each native estimate belongs to one action root. Values and final
 * point estimates are in fixed seat order. Unvisited actions have no estimates. */
export interface Analysis {
  readonly recovery?: string;
  readonly visits: number;
  readonly reusedVisits: number;
  readonly nodes: number;
  readonly ownership?: Ownership;
  readonly values: readonly number[];
  readonly scores?: readonly number[];
  readonly actions: readonly EvaluatedAction[];
  readonly line: readonly { readonly actor: number; readonly label: string; readonly visits: number }[];
}

export interface ChosenMove<E extends Evaluation = MoveEvaluation> {
  readonly choice: MoveChoice;
  readonly sampled?: boolean;
  readonly evaluation?: E;
}

export interface Review<E extends Evaluation = MoveEvaluation> {
  readonly evaluation: E;
}

export type EngineReport<Id extends AlgorithmId = AlgorithmId> =
  Id extends "mcts" ? ChosenMove<Analysis> | Review<Analysis> :
  Id extends ExternalId ? ChosenMove | Review : ChosenMove<never>;

/** Only a play result can be submitted to the game. */
export function engineMove(report: EngineReport) {
  if (!("choice" in report)) throw new Error("The engine did not select a move.");
  return report.choice.move;
}

export function describeChoice(report: ChosenMove<Evaluation>) {
  return (report.sampled ? "Sampled move · " : "Selected move · ") + report.choice.label;
}

export type Response = { root: SearchRoot } &
  ({ report: EngineReport; resident: readonly string[] } | { progress: Evaluation } | { error: string });

export function sameRoot(a: SearchRoot, b: SearchRoot): boolean {
  return a.match === b.match && a.revision === b.revision && a.node === b.node && a.actor === b.actor
    && a.prefix.length === b.prefix.length && a.prefix.every((action, i) => action === b.prefix[i]);
}
