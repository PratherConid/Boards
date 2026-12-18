import type { EvaluatorInfo } from "../core/rules.js";

export interface GridSpec {
  readonly sideLens: readonly number[];
  readonly embedScale: number;
  readonly connPx: number;
}

export interface CheckpointInfo {
  readonly id: string;
  readonly name: string;
  readonly encoder: string;
  readonly game: string;
  readonly keys: readonly string[];
  readonly grid?: GridSpec;
}

export interface Checkpoint extends CheckpointInfo {
  readonly bytes: Uint8Array;
  readonly spec: object;
  readonly inputs: readonly {
    name: string;
    axis: "boards" | "vertices" | "edges";
    dtype: "int64" | "float32";
    dims: readonly number[];
  }[];
}

export interface Selection {
  readonly evaluator: string;
  readonly checkpointId?: string;
}

export interface AvailableEvaluator extends EvaluatorInfo {
  readonly checkpoints: readonly CheckpointInfo[];
}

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
