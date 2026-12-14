import type { EmbeddedGraph } from "../../core/board.js";
import type { GridDimensions } from "../../core/grid.js";
import { engineRules } from "../../engine/adapter.js";
import { programNames, type ProgramName } from "./program-names.js";

type GridStart =
  | { readonly fen?: string; readonly seed?: never }
  | { readonly seed: number; readonly fen?: never };

type LabeledStart =
  | { readonly position?: string; readonly seed?: never }
  | { readonly seed: number; readonly position?: never };

type ChessStart =
  | { readonly variant?: "standard"; readonly fen?: string }
  | { readonly variant: "chess960"; readonly number?: number; readonly fen?: never }
  | { readonly variant: "chess960"; readonly fen: string; readonly number?: never }
  | ({ readonly variant: "rectangular" | "cylinder"; readonly dimensions: GridDimensions } & GridStart)
  | ({ readonly variant: "hexagonal"; readonly size: number; readonly fen?: never } & LabeledStart)
  | ({ readonly variant: "graph"; readonly board: EmbeddedGraph; readonly fen?: never } & LabeledStart);

export type ChessPrograms = Readonly<Record<ProgramName, string>>;

interface ChessSettings {
  readonly programs: ChessPrograms;
  readonly checkAttackOnKing: boolean;
  readonly drawLimits: { readonly claim: number; readonly automatic: number };
}

type ChessOptions = ChessStart & {
  readonly programs?: Partial<ChessPrograms>;
  readonly checkAttackOnKing?: boolean;
  readonly drawLimits?: Partial<ChessSettings["drawLimits"]>;
};

export type ChessGameConfig = { readonly game: "chess" } & ChessOptions;

export function chessRules(options: ChessOptions = {}) {
  return engineRules<ChessGameConfig & ChessSettings>({ ...options, game: "chess" });
}

let defaults: ChessSettings | undefined;

/** The setup editor and record tools share the engine's defaults. */
export function chessDefaults(): ChessSettings {
  if (!defaults) {
    const { programs, checkAttackOnKing, drawLimits } = chessRules().resolved;
    defaults = Object.freeze({ programs: Object.freeze(programs), checkAttackOnKing, drawLimits: Object.freeze(drawLimits) });
  }
  return defaults;
}

export function customChessPrograms(programs?: Partial<ChessPrograms>): boolean {
  return !!programs && programNames.some(key => programs[key] !== undefined && programs[key] !== chessDefaults().programs[key]);
}
