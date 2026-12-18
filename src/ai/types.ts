import type { EvaluatorInfo } from "../core/rules.js";
import type { GtpEngineInfo, GtpOptions, GtpSettings } from "../games/go/gtp/settings.js";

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

export interface ExternalEngines {
  readonly gtp?: readonly GtpEngineInfo[];
}

export interface EngineOptions {
  readonly evaluators: readonly AvailableEvaluator[];
  readonly gtp?: GtpOptions;
}

export type SeatEngines = readonly (EngineStatus | null)[];

/** These options belong to individual algorithms, not to the match or host. */
export interface AlgorithmOptions {
  random: {};
  "random-no-eye-fill": {};
  gtp: GtpSettings;
  mcts: Selection & {
    readonly visits: number;
    readonly temperature: number;
  };
}

export type AlgorithmId = keyof AlgorithmOptions;
export type SamplingId = "random" | "random-no-eye-fill";
export type EngineSettings<Id extends AlgorithmId = AlgorithmId> = {
  [K in Id]: { readonly algorithm: K } & AlgorithmOptions[K];
}[Id];

/** View-only information about an online seat with a missing model. */
export type EngineStatus = EngineSettings & {
  readonly fallbackFor?: EngineSettings;
  readonly fallbackTurns?: number;
};

export type EngineHost = "browser" | "server" | "terminal";

/** The browser can run a seat locally or delegate it to the server. */
export type EngineChoice = EngineSettings & {
  readonly host: Exclude<EngineHost, "terminal">;
};
