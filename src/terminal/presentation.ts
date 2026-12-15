import type { BoardGraph } from "../core/board.js";
import type { PieceView, PositionView } from "../core/rules.js";

export interface TerminalPresentation {
  symbol?(piece: PieceView): string;
  lines?(board: BoardGraph, seats: readonly string[], position: PositionView): readonly string[] | undefined;
}

export function sidedSymbols(symbols: Readonly<Record<string, string>>): (piece: PieceView) => string {
  return piece => {
    const symbol = piece.symbol ?? symbols[piece.kind] ?? String(piece.color + 1);
    return piece.color === 1 ? symbol.toLowerCase() : symbol;
  };
}
