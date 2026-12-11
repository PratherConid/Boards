import type { GameResult } from "../../core/rules.js";
import { gridIndex } from "../../core/grid.js";
import { readCastleLines, type CastleLine, type ChessVariant } from "./castling.js";
import { rectangularGeometry, type ChessGeometry } from "./geometry.js";
import { bishop, black, king, knight, pawn, queen, rook, white, type Side } from "./pieces.js";

export const startFen = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";

export interface ChessDimensions {
  readonly width: number;
  readonly height: number;
  readonly wrapFiles?: boolean;
}

export const standardDimensions = { width: 8, height: 8 } as const;
export const isStandardBoard = ({ width, height, wrapFiles }: ChessDimensions) => width === 8 && height === 8 && !wrapFiles;

export interface ChessBoard extends ChessDimensions {
  readonly squares: readonly number[];
  readonly side: Side;
  readonly castling: number;
  readonly castleLines: readonly CastleLine[];
  readonly variant: ChessVariant;
  readonly geometry: ChessGeometry;
  readonly enPassant: number | null;
  readonly halfmoves: number;
  readonly fullmove: number;
}

export interface ChessPosition extends ChessBoard {
  readonly ply: number;
  readonly history: readonly string[];
  readonly ending: GameResult | null;
}

export interface ChessMove {
  readonly from: number;
  readonly to: number;
  readonly promotion?: typeof queen | typeof rook | typeof bishop | typeof knight;
  readonly castle?: CastleLine;
}

export function squareName(square: number, width = 8): string {
  return String.fromCharCode(97 + square % width) + (1 + Math.floor(square / width));
}

export function parseSquare(label: string, { width, height }: ChessDimensions = standardDimensions): number | undefined {
  if (!/^[a-p][1-9][0-9]?$/i.test(label)) return undefined;
  return gridIndex(label.toLowerCase().charCodeAt(0) - 97, Number(label.slice(1)) - 1, width, height);
}

function checkDimensions({ width, height, wrapFiles }: ChessDimensions) {
  if (![width, height].every(size => Number.isInteger(size) && size >= 4 && size <= 16)) {
    throw new Error("Experimental chess boards use 4 to 16 squares per side.");
  }
  if (wrapFiles !== undefined && typeof wrapFiles !== "boolean") throw new Error("Set whether Chess files wrap.");
}

export function startingFen(dimensions: ChessDimensions): string {
  checkDimensions(dimensions);
  if (isStandardBoard(dimensions)) return startFen;
  const { width, height } = dimensions;
  if (width < 8) throw new Error("Provide a starting FEN for a board narrower than eight files.");
  const left = Math.floor((width - 8) / 2);
  const right = width - 8 - left;
  const padded = (rank: string) => `${left || ""}${rank}${right || ""}`;
  const rows = [
    padded("rnbqkbnr"), padded("pppppppp"), ...Array<string>(height - 4).fill(String(width)),
    padded("PPPPPPPP"), padded("RNBQKBNR"),
  ];
  return `${rows.join("/")} w - - 0 1`;
}

export function parseFen(fen: string, dimensions: ChessDimensions = standardDimensions, variant: ChessVariant = "standard"): ChessBoard {
  checkDimensions(dimensions);
  if (variant === "hexagonal") throw new Error("Use the hexagonal starting position for this variant.");
  if (variant !== "standard" && variant !== "chess960") throw new Error("Unknown Chess variant.");
  if (variant === "chess960" && !isStandardBoard(dimensions)) throw new Error("Chess960 uses a flat 8×8 board.");
  const { width, height, wrapFiles } = dimensions;
  const fields = fen.trim().split(/\s+/);
  if (fields.length !== 6) throw new Error("A FEN position needs all six fields.");
  const [layout, active, rights, target, halfmoveText, fullmoveText] = fields;
  const rows = layout.split("/");
  if (rows.length !== height) throw new Error(`FEN must contain ${height} ranks.`);
  const squares: number[] = [];
  for (const row of rows.reverse()) {
    const rank: number[] = [];
    const tokens = row.match(/\d+|[a-z]/gi) ?? [];
    if (tokens.join("") !== row) throw new Error("FEN contains an unknown piece.");
    for (const token of tokens) {
      if (/^\d+$/.test(token)) {
        if (!/^[1-9]\d?$/.test(token) || Number(token) > width) throw new Error("Invalid FEN empty-square count.");
        rank.push(...Array<number>(Number(token)).fill(0));
        continue;
      }
      const piece = " pnbrqk".indexOf(token.toLowerCase());
      if (piece <= 0) throw new Error("FEN contains an unknown piece.");
      rank.push(token === token.toUpperCase() ? piece : -piece);
    }
    if (rank.length !== width) throw new Error(`Every FEN rank must have ${width} squares.`);
    squares.push(...rank);
  }
  if (squares.filter(piece => piece === king).length !== 1 || squares.filter(piece => piece === -king).length !== 1) {
    throw new Error("Chess needs one king per side.");
  }
  if ([...squares.slice(0, width), ...squares.slice(-width)].some(piece => Math.abs(piece) === pawn)) {
    throw new Error("Pawns on the last rank must be promoted.");
  }
  if (active !== "w" && active !== "b") throw new Error("Invalid side to move.");
  const side = active === "w" ? white : black;
  if (!isStandardBoard(dimensions) && rights !== "-") throw new Error("This board geometry has no castling.");
  const castleLines = readCastleLines(squares, rights, variant);
  const castling = castleLines.reduce((rights, rule) => rights | rule.right, 0);
  const enPassant = target === "-" ? null : parseSquare(target, dimensions);
  if (enPassant === undefined || (enPassant !== null
      && (height < 5 || Math.floor(enPassant / width) !== (side === white ? height - 3 : 2) || squares[enPassant] !== 0
        || squares[enPassant - side * width] !== -side * pawn || squares[enPassant + side * width] !== 0))) {
    throw new Error("Invalid en passant target.");
  }
  const halfmoves = Number(halfmoveText);
  const fullmove = Number(fullmoveText);
  if (!/^\d+$/.test(halfmoveText) || !/^\d+$/.test(fullmoveText) || !Number.isSafeInteger(halfmoves)
      || !Number.isSafeInteger(fullmove) || fullmove < 1) {
    throw new Error("Invalid move counters.");
  }
  return { width, height, wrapFiles, squares, side, castleLines, castling, variant, enPassant, halfmoves, fullmove,
    geometry: rectangularGeometry(dimensions) };
}

export function formatFen(position: ChessBoard): string {
  if (position.variant === "hexagonal") throw new Error("Rectangular FEN cannot represent this board.");
  const rows: string[] = [];
  const { width, height } = position;
  for (let rank = height - 1; rank >= 0; rank--) {
    let row = "";
    let empty = 0;
    for (const piece of position.squares.slice(rank * width, (rank + 1) * width)) {
      if (!piece) {
        empty++;
        continue;
      }
      if (empty) row += empty;
      empty = 0;
      const token = " pnbrqk"[Math.abs(piece)];
      row += piece > 0 ? token.toUpperCase() : token;
    }
    rows.push(row + (empty || ""));
  }
  const rights = position.castleLines.filter(rule => position.castling & rule.right).map(rule => rule.mark).join("") || "-";
  const side = position.side === white ? "w" : "b";
  const target = position.enPassant === null ? "-" : squareName(position.enPassant, width);
  return `${rows.join("/")} ${side} ${rights} ${target} ${position.halfmoves} ${position.fullmove}`;
}
