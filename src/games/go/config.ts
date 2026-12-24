import type { EmbeddedGraph, GraphDefinition } from "../../core/board.js";
import { compileClegBoard } from "../../core/cleg/index.js";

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

export interface ColorScoring {
  readonly territory: readonly number[];
  readonly stones: readonly number[];
  /** Rows select the capturing seat. Columns select the seat receiving points. */
  readonly captures: readonly (readonly number[])[];
}

export interface GoConfig {
  readonly board: GraphDefinition;
  readonly cleg?: { readonly source: string; readonly seed: number | null };
  readonly seatCount: number;
  /** Hex colors in stone number order. Stone 1 uses the first entry. */
  readonly stones: readonly string[];
  readonly turns: readonly GoTurn[];
  readonly scoring?: readonly ColorScoring[];
  readonly playerLimits?: readonly (readonly (number | null)[])[];
  readonly globalLimits?: readonly (number | null)[];
  readonly forcedPassOnly?: boolean;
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

export function areaScoring(seats: number, beneficiaries: readonly number[]): ColorScoring {
  const weights = Array.from({ length: seats }, (_, seat) => Number(beneficiaries.includes(seat)));
  return { territory: weights, stones: weights, captures: weights.map(() => Array<number>(seats).fill(0)) };
}

/** In two-seat territory scoring a removed stone is a prisoner of the other
 * color. Both rows agree even if the user enables self-capture. */
export const territoryScoring: readonly ColorScoring[] = [
  { territory: [1, 0], stones: [0, 0], captures: [[0, 1], [0, 1]] },
  { territory: [0, 1], stones: [0, 0], captures: [[1, 0], [1, 0]] },
];

export function defaultScoring(options: GoOptions): readonly ColorScoring[] {
  const n = options.seatCount;
  return options.scoring ?? options.stones.map((_, color) => areaScoring(n, [color % n]));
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
