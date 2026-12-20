import type { EmbeddedGraph, GraphDefinition } from "../../core/board.js";
import { engineRules } from "../../engine/adapter.js";

export type Resolution = "owner" | "random";
export type ResolutionOrder = "opponents-first" | "mover-first";
export type FailedPlacement = "restore" | "keep" | "retry";

export interface QuantumGoGameConfig {
  readonly game: "quantum-go";
  readonly board?: GraphDefinition;
  readonly players?: number;
  readonly groupSizes?: readonly number[];
  readonly resolution?: Resolution;
  readonly resolveSameColor?: boolean;
  readonly touchAutocollapse?: boolean;
  readonly resolutionOrder?: ResolutionOrder;
  readonly failedPlacement?: FailedPlacement;
}

export type QuantumDefinition = Required<Omit<QuantumGoGameConfig, "board">> & { readonly board: EmbeddedGraph };

export interface QuantumGoView {
  readonly captures: readonly number[];
  /** Stone number at each owned empty vertex of the visible board, zero elsewhere. */
  readonly territory: readonly number[];
}

export function parseGroupSizes(input: string): number[] {
  const sizes = input.split(",").map(value => value.trim());
  if (sizes.some(size => !/^\d+$/.test(size) || !Number.isSafeInteger(Number(size)))) {
    throw new Error("Enter positive integer group sizes separated by commas.");
  }
  return sizes.map(Number);
}

export function quantumRules(options: Omit<QuantumGoGameConfig, "game"> = {}) {
  return engineRules({ ...options, game: "quantum-go" });
}
