import { bishop, black, king, knight, opposite, pawn, queen, rook, type Side } from "./pieces.js";
import type { ChessBoard, ChessMove } from "./position.js";

export const promotionKinds = [queen, rook, bishop, knight] as const;

export function attacked(position: ChessBoard, target: number, by: Side): boolean {
  const { squares, geometry } = position;
  for (const [dx, dy] of geometry.pawnCaptures(by)) {
    const origin = geometry.offset(target, -dx, -dy);
    if (origin !== undefined && squares[origin] === by * pawn) return true;
  }
  for (const [dx, dy] of geometry.knightLeaps) {
    const origin = geometry.offset(target, dx, dy);
    if (origin !== undefined && squares[origin] === by * knight) return true;
  }
  for (const { direction: [dx, dy], attacker } of geometry.rays) {
    for (let distance = 1; distance <= geometry.reach; distance++) {
      const origin = geometry.offset(target, dx * distance, dy * distance);
      if (origin === undefined || origin === target) break;
      const piece = squares[origin] * by;
      if (!piece) continue;
      if (piece === queen || piece === attacker || (distance === 1 && piece === king)) return true;
      break;
    }
  }
  return false;
}

export function inCheck(position: ChessBoard, side: Side = position.side): boolean {
  return attacked(position, position.squares.indexOf(side * king), opposite(side));
}

function pawnMoves(position: ChessBoard, from: number): ChessMove[] {
  const { side, squares, geometry } = position;
  const moves: ChessMove[] = [];
  const add = (to: number) => {
    if (geometry.offset(to, 0, side) === undefined) {
      for (const promotion of promotionKinds) moves.push({ from, to, promotion });
    } else {
      moves.push({ from, to });
    }
  };
  const forward = geometry.offset(from, 0, side);
  if (forward !== undefined && !squares[forward]) {
    add(forward);
    const double = geometry.offset(from, 0, side * 2);
    if (double !== undefined && geometry.pawnStart(from, side) && !squares[double]) add(double);
  }
  for (const [dx, dy] of geometry.pawnCaptures(side)) {
    const to = geometry.offset(from, dx, dy);
    if (to !== undefined
        && ((squares[to] * side < 0 && Math.abs(squares[to]) !== king) || to === position.enPassant)) add(to);
  }
  return moves;
}

function pieceMoves(position: ChessBoard, from: number, piece: number): ChessMove[] {
  if (piece === pawn) return pawnMoves(position, from);
  const { squares, side, geometry } = position;
  const directions = piece === knight ? geometry.knightLeaps : piece === bishop ? geometry.diagonal
    : piece === rook ? geometry.orthogonal : geometry.compass;
  const reach = piece === knight || piece === king ? 1 : geometry.reach;
  const moves: ChessMove[] = [];
  const reached = position.wrapFiles ? new Set<number>() : undefined;
  for (const [dx, dy] of directions) {
    for (let distance = 1; distance <= reach; distance++) {
      const to = geometry.offset(from, dx * distance, dy * distance);
      if (to === undefined || squares[to] * side > 0 || Math.abs(squares[to]) === king) break;
      if (!reached?.has(to)) moves.push({ from, to });
      reached?.add(to);
      if (squares[to]) break;
    }
  }
  if (piece === king && position.castling) moves.push(...castleMoves(position, from));
  return moves;
}

function castleMoves(position: ChessBoard, from: number): ChessMove[] {
  const { side, squares, castling, castleLines } = position;
  const transit = [...squares];
  transit[from] = 0;
  const crossings = { ...position, squares: transit };
  return castleLines.flatMap(castle =>
    castle.from === from && castle.side === side && (castling & castle.right)
      && squares[castle.rookFrom] === side * rook && castle.empty.every(square => !squares[square])
      && castle.transit.every(square => !attacked(crossings, square, opposite(side)))
      ? [{ from, to: castle.to, castle }] : []);
}

export function advanceChess(position: ChessBoard, move: ChessMove): ChessBoard {
  const { side, width, height, wrapFiles, castleLines, variant, geometry } = position;
  const { from, to, promotion, castle } = move;
  const squares = [...position.squares];
  const piece = Math.abs(squares[from]);
  const enPassantCapture = piece === pawn && to === position.enPassant;
  const capture = !castle && (Boolean(squares[to]) || enPassantCapture);
  squares[from] = 0;
  if (castle) squares[castle.rookFrom] = 0;
  squares[to] = side * (promotion ?? piece);
  if (castle) squares[castle.rookTo] = side * rook;
  if (enPassantCapture) squares[geometry.offset(to, 0, -side)!] = 0;
  let castling = position.castling;
  for (const rule of castleLines) {
    if ((piece === king && side === rule.side) || from === rule.rookFrom || to === rule.rookFrom) castling &= ~rule.right;
  }
  return {
    width, height, wrapFiles, squares, castleLines, variant, geometry,
    side: opposite(side),
    castling,
    enPassant: piece === pawn && geometry.offset(from, 0, side * 2) === to ? geometry.offset(from, 0, side)! : null,
    halfmoves: piece === pawn || capture ? 0 : position.halfmoves + 1,
    fullmove: position.fullmove + (side === black ? 1 : 0),
  };
}

export function legalChessMoves(position: ChessBoard): ChessMove[] {
  const moves: ChessMove[] = [];
  for (const [from, piece] of position.squares.entries()) {
    if (piece * position.side <= 0) continue;
    for (const move of pieceMoves(position, from, Math.abs(piece))) {
      if (!inCheck(advanceChess(position, move), position.side)) moves.push(move);
    }
  }
  return moves;
}

export function repetitionKey(position: ChessBoard): string {
  let target: number | null = null;
  if (position.enPassant !== null) {
    for (const [dx, dy] of position.geometry.pawnCaptures(position.side)) {
      const from = position.geometry.offset(position.enPassant, -dx, -dy);
      if (from !== undefined && position.squares[from] === position.side * pawn
          && !inCheck(advanceChess(position, { from, to: position.enPassant }), position.side)) {
        target = position.enPassant;
        break;
      }
    }
  }
  const rights = position.castleLines.filter(line => position.castling & line.right).map(line => line.mark).join("");
  return `${position.width}x${position.height}:${position.wrapFiles ? "wrap" : position.variant}:${position.side}:${rights}:${target}:${position.squares.join(",")}`;
}

