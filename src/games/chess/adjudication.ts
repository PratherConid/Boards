import { advanceChess, inCheck, legalChessMoves, repetitionKey } from "./movement.js";
import { bishop, black, king, knight, opposite, pawn, queen, rook, white, type Side } from "./pieces.js";
import type { ChessBoard, ChessMove } from "./position.js";

export function hasNonKing(position: ChessBoard, side: Side): boolean {
  return position.squares.some(piece => piece * side > 0 && Math.abs(piece) !== king);
}

function couldMateFromMaterial(position: ChessBoard, side: Side): boolean {
  const { squares, geometry, wrapFiles, variant } = position;
  const mine = squares.filter(piece => piece * side > 0 && Math.abs(piece) !== king).map(Math.abs);
  if (!mine.length) return false;
  if (wrapFiles || variant === "hexagonal" || mine.some(kind => kind === pawn || kind === rook || kind === queen)) return true;
  if (mine.includes(knight)) {
    // A lone knight needs a defending piece to obstruct an escape square without capturing it.
    return mine.length > 1 || squares.some(piece => piece * side < 0 && Math.abs(piece) !== king && Math.abs(piece) !== queen);
  }
  if (squares.some(piece => Math.abs(piece) === pawn || Math.abs(piece) === knight)) return true;
  const shades = new Set(squares.flatMap((piece, square) => Math.abs(piece) === bishop ? [geometry.cellColor(square)] : []));
  return shades.size > 1;
}

function canReachPawn(board: ChessBoard, side: Side): boolean {
  const { squares, geometry } = board;
  const enemy = opposite(side);
  const attacks = new Set<number>();
  for (const [from, piece] of squares.entries()) if (piece === enemy * pawn) {
    for (const [dx, dy] of geometry.pawnCaptures(enemy)) {
      const at = geometry.offset(from, dx, dy);
      if (at !== undefined) attacks.add(at);
    }
  }
  const start = squares.indexOf(side * king);
  const seen = new Set<number>([start]);
  const pending = [start];
  while (pending.length) {
    const from = pending.pop()!;
    for (const [dx, dy] of geometry.compass) {
      const at = geometry.offset(from, dx, dy);
      if (at === undefined || seen.has(at) || squares[at] === side * pawn || attacks.has(at)) continue;
      if (squares[at] === enemy * pawn) return true;
      seen.add(at);
      pending.push(at);
    }
  }
  return false;
}

function sealedPawnWall(board: ChessBoard): boolean {
  const { squares, geometry, enPassant } = board;
  if (enPassant !== null || squares.some(piece => piece && Math.abs(piece) !== pawn && Math.abs(piece) !== king)) return false;
  for (const [from, piece] of squares.entries()) {
    if (Math.abs(piece) !== pawn) continue;
    const side = piece > 0 ? white : black;
    const ahead = geometry.offset(from, 0, side);
    if (ahead !== undefined && Math.abs(squares[ahead]) !== pawn) return false;
    if (geometry.pawnCaptures(side).some(([dx, dy]) => {
      const target = geometry.offset(from, dx, dy);
      return target !== undefined && squares[target] === -piece;
    })) return false;
  }
  // Ignoring the other king only gives each king more ways to reach a pawn.
  return !canReachPawn(board, white) && !canReachPawn(board, black);
}

export function matingPossibilities(position: ChessBoard, legal: readonly ChessMove[]): readonly [white: boolean, black: boolean] {
  if (position.variant === "hexagonal") return [hasNonKing(position, white), hasNonKing(position, black)];
  let current = position, moves = legal;
  if (moves.length === 1) {
    const forced = new Set<string>();
    do {
      const key = repetitionKey(current);
      if (forced.has(key)) return [false, false];
      forced.add(key);
      current = advanceChess(current, moves[0]);
      moves = legalChessMoves(current);
    } while (moves.length === 1);
  }
  if (!moves.length) {
    const mate = inCheck(current);
    return [mate && current.side === black, mate && current.side === white];
  }
  if (sealedPawnWall(current)) return [false, false];
  return [couldMateFromMaterial(current, white), couldMateFromMaterial(current, black)];
}
