import type { GraphDefinition } from "../../core/board.js";
import { compileClegBoard } from "../../core/cleg/index.js";

export type ScoreRule = "stone" | "territoryonly" | "area" | "territory";
export type KoRule = "simple" | "positional" | "situational";

export interface GoTurn {
  readonly player: number;
  readonly stones: readonly number[];
  readonly protected?: readonly number[];
  readonly friendly?: readonly number[];
}

export interface GoConfig {
  readonly board: GraphDefinition;
  readonly seats: readonly string[];
  readonly stones: readonly { readonly name: string; readonly color: string }[];
  readonly turns: readonly GoTurn[];
  readonly stoneOwners?: readonly (readonly number[])[];
  readonly playerLimits?: readonly (readonly (number | null)[])[];
  readonly globalLimits?: readonly (number | null)[];
  readonly forcedPassOnly?: boolean;
  readonly scoreRule?: ScoreRule;
  readonly komi?: readonly number[];
  readonly koRule?: KoRule;
  readonly allowSuicide?: boolean;
  readonly maxPlies?: number | null;
  readonly setup?: readonly number[];
}

export type GoOptions = Omit<GoConfig, "board">;

export interface GoGameConfig {
  readonly game: "go";
  readonly rules: GoConfig;
}

export function defaultStoneOwners(options: GoOptions): readonly (readonly number[])[] {
  return options.stoneOwners ?? options.stones.map((_, color) => [color % options.seats.length]);
}

export function standardGoOptions(): GoOptions {
  return {
    seats: ["Black", "White"],
    stones: [{ name: "Black", color: "#282929" }, { name: "White", color: "#f9f5e8" }],
    turns: [{ player: 0, stones: [1] }, { player: 1, stones: [2] }],
    komi: [0, 7.5],
  };
}

export function standardGo(size = 9, board: GraphDefinition = goRectangle(size, size)): GoConfig {
  return { ...standardGoOptions(), board };
}

export function goRectangle(width: number, height: number): GraphDefinition {
  if (![width, height].every(size => Number.isSafeInteger(size) && size > 0)) {
    throw new Error("Board width and height must be positive integers.");
  }
  return compileClegBoard(`rectB(${width}, ${height});`);
}
