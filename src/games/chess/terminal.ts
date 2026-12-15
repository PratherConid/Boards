import type { GameConfig } from "../catalog.js";
import { sidedSymbols } from "../../terminal/presentation.js";
import { xiangqiBoard, xiangqiOpening } from "./position.js";

export const chessStarts = {
  chess: (fen?: string): GameConfig => ({ game: "chess", fen }),
  xiangqi: (fen?: string): GameConfig => fen === undefined ? xiangqiOpening : { ...xiangqiBoard, fen },
  chess960: (number?: string): GameConfig => ({ game: "chess", variant: "chess960", number: Number(number ?? 518) }),
  "hex-chess": (size?: string): GameConfig => ({ game: "chess", variant: "hexagonal", size: Number(size ?? 6) }),
};

export const chessTerminal = { symbol: sidedSymbols({ pawn: "P", king: "K", queen: "Q", rook: "R", bishop: "B", knight: "N" }) };
