import type { GameRequest } from "../catalog.js";
import { sidedSymbols } from "../../terminal/presentation.js";
import { xiangqiBoard, xiangqiOpening } from "./position.js";

export const chessStarts = {
  chess: (fen?: string): GameRequest => ({ game: "chess", fen }),
  xiangqi: (fen?: string): GameRequest => fen === undefined ? xiangqiOpening : { ...xiangqiBoard, fen },
  chess960: (number?: string): GameRequest => ({ game: "chess", variant: "chess960", number: Number(number ?? 518) }),
  "hex-chess": (size?: string): GameRequest => ({ game: "chess", variant: "hexagonal", size: Number(size ?? 6) }),
};

export const chessTerminal = { symbol: sidedSymbols({ pawn: "P", king: "K", queen: "Q", rook: "R", bishop: "B", knight: "N" }) };
