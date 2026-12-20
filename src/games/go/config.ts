import type { EmbeddedGraph, GraphDefinition } from "../../core/board.js";
import { compileClegBoard } from "../../core/cleg/index.js";

export type ScoreRule = "stone" | "territoryonly" | "area" | "territory";
export type KoRule = "simple" | "positional" | "situational";

export const goBoardDefaults = { preset: "rect_9_9", source: "rectB(9, 9);" } as const;
export const goStonePalette = [
  "#282929", "#f9f5e8", "#b65852", "#438670", "#dab052",
  "#53799f", "#806287", "#428f97", "#bf7792", "#856350",
] as const;

export interface GoTurn {
  readonly player: number;
  readonly stones: readonly number[];
  readonly protected?: readonly number[];
  readonly friendly?: readonly number[];
}

export interface GoConfig {
  readonly board: GraphDefinition;
  readonly cleg?: { readonly source: string; readonly seed: number | null };
  readonly seatCount: number;
  /** Hex colors in stone number order. Stone 1 uses the first entry. */
  readonly stones: readonly string[];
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

export type GoOptions = Omit<GoConfig, "board" | "cleg">;

export interface GoGameConfig {
  readonly game: "go";
  readonly rules: GoConfig;
}

export interface GoDefinition {
  readonly game: "go";
  readonly rules: Required<Omit<GoConfig, "cleg" | "board" | "turns">> & Pick<GoConfig, "cleg"> & {
    readonly board: EmbeddedGraph;
    readonly turns: readonly Required<GoTurn>[];
  };
}

export function defaultStoneOwners(options: GoOptions): readonly (readonly number[])[] {
  return options.stoneOwners ?? options.stones.map((_, color) => [color % options.seatCount]);
}

export function standardGoOptions(): GoOptions {
  return {
    seatCount: 2,
    stones: goStonePalette.slice(0, 2),
    turns: [{ player: 0, stones: [1] }, { player: 1, stones: [2] }],
    komi: [0, 7.5],
  };
}

export function standardGo(size = 9, board?: GraphDefinition): GoConfig {
  if (board) return { ...standardGoOptions(), board };
  return { ...standardGoOptions(), board: goRectangle(size, size), cleg: { source: rectangleSource(size, size), seed: 0 } };
}

export function rectangleSource(width: number, height: number) {
  return `rectB(${width}, ${height});`;
}

export function goRectangle(width: number, height: number): GraphDefinition {
  if (![width, height].every(size => Number.isSafeInteger(size) && size > 0)) {
    throw new Error("Board width and height must be positive integers.");
  }
  return compileClegBoard(rectangleSource(width, height));
}
