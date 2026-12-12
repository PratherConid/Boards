import { engineRules } from "../../engine/adapter.js";
import type { ChessDimensions } from "./position.js";

export interface ChessGameConfig {
  readonly game: "chess";
  readonly fen?: string;
  readonly dimensions?: ChessDimensions;
  readonly variant?: "standard" | "chess960" | "hexagonal";
  readonly number?: number;
}

export function chessRules(
  fen?: string, dimensions?: ChessDimensions, opening: Pick<ChessGameConfig, "variant" | "number"> = {},
) {
  return engineRules<ChessGameConfig>({ game: "chess", fen, dimensions, variant: opening.variant, number: opening.number });
}
