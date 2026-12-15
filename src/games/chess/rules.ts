import type { EmbeddedGraph } from "../../core/board.js";
import type { GridDimensions } from "../../core/grid.js";
import { engineRules } from "../../engine/adapter.js";
import type { pieceNames } from "./pieces.js";
import type { ProgramName } from "./program-names.js";

type Generated =
  | { readonly opening: "xiangqi"; readonly seed?: never }
  | { readonly opening?: never; readonly seed: number };

type GridStart =
  | { readonly fen?: string; readonly seed?: never; readonly opening?: never }
  | (Generated & { readonly fen?: never });

type LabeledStart =
  | { readonly position?: string; readonly seed?: never; readonly opening?: never }
  | (Generated & { readonly position?: never });

type ChessStart =
  | ({ readonly variant?: "standard" } & GridStart)
  | { readonly variant: "chess960"; readonly number?: number; readonly fen?: never }
  | { readonly variant: "chess960"; readonly fen: string; readonly number?: never }
  | ({ readonly variant: "rectangular" | "cylinder"; readonly dimensions: GridDimensions } & GridStart)
  | ({ readonly variant: "hexagonal"; readonly size: number; readonly fen?: never } & LabeledStart)
  | ({ readonly variant: "graph"; readonly board: EmbeddedGraph; readonly fen?: never } & LabeledStart);

export type ChessPrograms = Readonly<Record<ProgramName, string>>;

export interface CustomPiece {
  readonly name: string;
  readonly symbol: string;
  readonly program: string;
}

export interface ChessExtensions {
  readonly palaceCenters?: readonly [string, string];
  readonly baseDefinitions?: string;
  readonly customPieces?: readonly CustomPiece[];
}

interface ChessSettings {
  readonly checkAttackOnKing: boolean;
  readonly drawLimits: { readonly claim: number; readonly automatic: number };
}

type ChessOptions = ChessStart & ChessExtensions & {
  readonly checkAttackOnKing?: boolean;
  readonly drawLimits?: Partial<ChessSettings["drawLimits"]>;
};

export type ChessGameConfig = { readonly game: "chess" } & ChessOptions;

type PieceSymbols = Readonly<Record<typeof pieceNames[number], string>>;

export interface ChessRuleDefaults {
  readonly programs: ChessPrograms;
  readonly pieceSymbols: PieceSymbols;
}

export function chessRules(options: ChessOptions = {}) {
  return engineRules<ChessGameConfig & ChessSettings, { readonly defaultPrograms: ChessPrograms; readonly pieceSymbols: PieceSymbols }>({ ...options, game: "chess" });
}

type ChessDefaults = ChessSettings & ChessRuleDefaults;
let defaults: ChessDefaults | undefined;

/** The setup editor and record tools share the engine's defaults. */
export function chessDefaults(): ChessDefaults {
  if (!defaults) {
    const { defaultPrograms: programs, pieceSymbols, resolved: { checkAttackOnKing, drawLimits } } = chessRules();
    defaults = Object.freeze({
      programs: Object.freeze(programs), pieceSymbols: Object.freeze(pieceSymbols),
      checkAttackOnKing, drawLimits: Object.freeze(drawLimits),
    });
  }
  return defaults;
}

export function customChessPrograms(config: ChessExtensions): boolean {
  return !!(config.customPieces?.length || config.baseDefinitions?.trim());
}
