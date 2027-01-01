import type { EvaluatorInfo, ModelTarget } from "../core/rules.js";
import type { GoSearchUtility, PlayerSearch, SearchControl } from "../core/views.generated.js";
import type { ExternalOptions, ExternalSettings } from "./external.js";
export type { ExternalEngines } from "./external.js";

export interface CheckpointInfo {
  readonly id: string;
  readonly name: string;
  readonly target: ModelTarget;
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

export interface EngineOptions extends ExternalOptions {
  readonly searchControl: SearchControl | null;
  readonly evaluators: readonly AvailableEvaluator[];
}

export type SeatEngines = readonly (EngineStatus | null)[];
export type PlayerOptions = Partial<PlayerSearch<GoSearchUtility>>;

/** These options belong to individual algorithms, not to the match or host. */
export interface AlgorithmOptions extends ExternalSettings {
  random: {};
  "random-no-eye-fill": {};
  mcts: Selection & {
    readonly visits: number;
    readonly temperature: number;
    readonly search?: PlayerOptions;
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
