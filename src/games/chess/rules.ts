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

export type ChessDefinition = { readonly game: "chess" } & ChessSettings & ChessExtensions & (
  | { readonly variant: "standard" | "chess960"; readonly fen: string }
  | { readonly variant: "rectangular" | "cylinder"; readonly dimensions: GridDimensions; readonly fen: string }
  | { readonly variant: "hexagonal"; readonly size: number; readonly position: string; readonly fen?: never }
  | { readonly variant: "graph"; readonly board: EmbeddedGraph; readonly position: string; readonly fen?: never }
);

type PieceSymbols = Readonly<Record<typeof pieceNames[number], string>>;

export interface ChessMetadata {
  readonly defaultPrograms: ChessPrograms;
  readonly pieceSymbols: PieceSymbols;
}

export interface ChessRuleDefaults {
  readonly programs: ChessPrograms;
  readonly pieceSymbols: PieceSymbols;
}

export function chessRules(options: ChessOptions = {}) {
  return engineRules({ ...options, game: "chess" });
}

type ChessDefaults = ChessSettings & ChessRuleDefaults & { readonly fen: string };
let defaults: ChessDefaults | undefined;

/** The setup editor and record tools share the engine's defaults. */
export function chessDefaults(): ChessDefaults {
  if (!defaults) {
    const { defaultPrograms: programs, pieceSymbols, resolved: { fen, checkAttackOnKing, drawLimits } } = chessRules();
    if (!fen) throw new Error("Missing standard Chess opening.");
    defaults = Object.freeze({
      fen,
      programs: Object.freeze(programs), pieceSymbols: Object.freeze(pieceSymbols),
      checkAttackOnKing, drawLimits: Object.freeze(drawLimits),
    });
  }
  return defaults;
}

export function customChessPrograms(config: ChessExtensions): boolean {
  return !!(config.customPieces?.length || config.baseDefinitions?.trim());
}

export type OrthodoxConfig = Extract<ChessDefinition, { variant: "standard" | "chess960" }>;

/** PGN and UCI share the ordinary piece alphabet and move semantics. */
export function orthodoxChess(config: ChessDefinition): config is OrthodoxConfig {
  return config.checkAttackOnKing && !config.palaceCenters && !customChessPrograms(config)
    && (config.variant === "standard" || config.variant === "chess960")
    && /^[pnbrqk1-8/]+$/i.test(config.fen.trim().split(/\s+/, 1)[0]);
}
