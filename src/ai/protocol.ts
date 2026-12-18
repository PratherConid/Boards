import type { RecordEvent } from "../core/game-tree.js";
import type { MoveChoice } from "../core/move.js";
import type { GameConfig } from "../games/catalog.js";
import type { AlgorithmId, Checkpoint, EngineSettings } from "./types.js";

export interface SearchRoot {
  readonly match: string;
  readonly revision: number;
  readonly node: number;
  readonly actor: number;
  readonly prefix: readonly number[];
}

export interface SearchRequest<Id extends AlgorithmId = AlgorithmId> {
  readonly root: SearchRoot;
  readonly config: GameConfig;
  readonly line: readonly RecordEvent[];
  readonly settings: EngineSettings<Id>;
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

/** An algorithm can return a complete choice without reporting search statistics. */
export interface ChosenMove {
  readonly choice: MoveChoice;
  readonly sampled?: boolean;
}

/** Every algorithm can select a move. Only MCTS has a policy for converting
 * a visit distribution into a move after a cache lookup. */
export type EngineReport<Id extends AlgorithmId = AlgorithmId> =
  ChosenMove | (Id extends "mcts" ? Analysis : never);

export function describeChoice(report: ChosenMove) {
  return (report.sampled ? "Sampled move · " : "Selected move · ") + report.choice.label;
}

export type Response = { root: SearchRoot } &
  ({ report: EngineReport; resident: readonly string[] } | { error: string });

export function sameRoot(a: SearchRoot, b: SearchRoot): boolean {
  return a.match === b.match && a.revision === b.revision && a.node === b.node && a.actor === b.actor
    && a.prefix.length === b.prefix.length && a.prefix.every((action, i) => action === b.prefix[i]);
}
