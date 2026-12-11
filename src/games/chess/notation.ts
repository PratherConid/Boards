import { inCheck, legalChessMoves } from "./movement.js";
import { pawn } from "./pieces.js";
import { squareName, type ChessMove, type ChessPosition } from "./position.js";

const letters = " PNBRQK";

function disambiguate(position: ChessPosition, move: ChessMove, choices: readonly ChessMove[]): string {
  const origin = squareName(move.from);
  const alternatives = choices.filter(other => !other.castle && other.from !== move.from && other.to === move.to
    && position.squares[other.from] === position.squares[move.from]);
  if (!alternatives.length) return "";
  if (alternatives.every(other => other.from % 8 !== move.from % 8)) return origin[0];
  if (alternatives.every(other => Math.floor(other.from / 8) !== Math.floor(move.from / 8))) return origin[1];
  return origin;
}

export function algebraicMove(position: ChessPosition, move: ChessMove, choices: readonly ChessMove[]): string {
  if (move.castle) return move.castle.rookFrom > move.from ? "O-O" : "O-O-O";
  const piece = Math.abs(position.squares[move.from]);
  const takes = !!position.squares[move.to] || (piece === pawn && move.to === position.enPassant);
  const prefix = piece === pawn ? takes ? squareName(move.from)[0] : ""
    : letters[piece] + disambiguate(position, move, choices);
  return prefix + (takes ? "x" : "") + squareName(move.to) + (move.promotion ? `=${letters[move.promotion]}` : "");
}

export function checkSuffix(position: ChessPosition): string {
  return !inCheck(position) ? "" : legalChessMoves(position).length ? "+" : "#";
}

export function normalizeAlgebraic(token: string): string {
  return token.trim().replace(/[+#?!]+$/, "").replace(/^0-0(?:-0)?$/, castle => castle.replaceAll("0", "O"))
    .replace(/[=](?=[QRBN]$)/, "");
}
