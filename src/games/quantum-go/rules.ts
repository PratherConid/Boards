import type { GraphDefinition } from "../../core/board.js";
import { compileClegBoard } from "../../core/cleg/index.js";
import { engineRules } from "../../engine/adapter.js";
import { goBoardDefaults } from "../go/config.js";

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

export const quantumDefaults = {
  players: 2, groupSizes: [1, 2, 3],
  resolution: "owner", resolveSameColor: true, touchAutocollapse: true,
  resolutionOrder: "opponents-first", failedPlacement: "restore",
} as const;

export function parseGroupSizes(input: string): number[] {
  const sizes = input.split(",").map(value => value.trim());
  if (sizes.some(size => !/^\d+$/.test(size) || !Number.isSafeInteger(Number(size)))) {
    throw new Error("Enter positive integer group sizes separated by commas.");
  }
  return sizes.map(Number);
}

export function quantumRules(options: Omit<QuantumGoGameConfig, "game"> = {}) {
  const {
    board = compileClegBoard(goBoardDefaults.source), players = quantumDefaults.players,
    groupSizes = quantumDefaults.groupSizes,
    resolveSameColor = quantumDefaults.resolveSameColor,
    touchAutocollapse = quantumDefaults.touchAutocollapse,
    resolution = quantumDefaults.resolution, resolutionOrder = quantumDefaults.resolutionOrder,
    failedPlacement = quantumDefaults.failedPlacement,
  } = options;
  return engineRules<Required<Omit<QuantumGoGameConfig, "board">>>({
    game: "quantum-go", board, players, groupSizes, resolution, resolveSameColor, touchAutocollapse,
    resolutionOrder, failedPlacement,
  });
}
