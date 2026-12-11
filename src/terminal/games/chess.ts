import type { GameConfig } from "../../games/catalog.js";
import { sidedSymbols } from "../presentation.js";

export const chessStarts = {
  chess: (fen?: string): GameConfig => ({ game: "chess", fen }),
  chess960: (number?: string): GameConfig => ({ game: "chess", variant: "chess960", number: Number(number ?? 518) }),
  "hex-chess": (): GameConfig => ({ game: "chess", variant: "hexagonal" }),
};

export const chessTerminal = { symbol: sidedSymbols({ pawn: "P", king: "K", queen: "Q", rook: "R", bishop: "B", knight: "N" }) };
