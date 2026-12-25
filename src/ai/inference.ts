import type { Checkpoint } from "./types.js";

interface GraphData {
  sources: number[];
  targets: number[];
  degree: number[];
  graph: number[];
  sizes: number[];
}

interface GridData {
  slots: number[];
  geometry: number[];
  cells: number;
}

export type Observation = { nodes: number[]; context: number[] } & (GraphData | GridData);
export interface Prediction {
  sites: number[];
  extras: number[];
  pairwiseAhead?: number[];
  utilities?: number[];
  scores?: number[];
}

/** The host owns the weights. Search needs only their identity, the
 * specification for the rules engine and one forward pass at a time. */
export interface Predictor {
  readonly model: Pick<Checkpoint, "id" | "spec">;
  predict(input: Observation): Promise<Prediction>;
}

export interface Inference {
  select(id: string, checkpoint?: Checkpoint): Promise<Predictor>;
  resident?(): readonly string[];
}
