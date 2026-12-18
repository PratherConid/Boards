import type { RecordEvent } from "../core/game-tree.js";
import type { MoveChoice } from "../core/move.js";
import type { GameConfig } from "../games/catalog.js";
import type { Checkpoint, EngineSettings } from "./types.js";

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


export type Response = { root: SearchRoot } &
  ({ analysis: EngineReport; resident: readonly string[] } | { error: string });

export function sameRoot(a: SearchRoot, b: SearchRoot): boolean {
  return a.match === b.match && a.revision === b.revision && a.node === b.node && a.actor === b.actor
    && a.prefix.length === b.prefix.length && a.prefix.every((action, i) => action === b.prefix[i]);
}
