import { graph } from "../../core/board.js";
import { enumeratedInput, option, vertices, type Move, type MoveChoice, type OptionSelection, type VertexList } from "../../core/move.js";
import type { GameResult, PositionView, Rules } from "../../core/rules.js";
import { rectangularBoard } from "../../core/topologies.js";
import { hasNonKing, matingPossibilities } from "./adjudication.js";
import type { ChessVariant } from "./castling.js";
import { hexagonalBoard, startingHexagonalChess } from "./hexagonal.js";
import { advanceChess, inCheck, legalChessMoves, promotionKinds, repetitionKey } from "./movement.js";
import { algebraicMove, checkSuffix, normalizeAlgebraic } from "./notation.js";
import { bishop, knight, opposite, pieceNames, queen, rook, seat } from "./pieces.js";
import {
  isStandardBoard, parseFen, squareName, standardDimensions, startingFen,
  type ChessDimensions, type ChessMove, type ChessPosition,
} from "./position.js";
import { startingFen960 } from "./starting-960.js";

export interface ChessGameConfig {
  readonly game: "chess";
  readonly fen?: string;
  readonly dimensions?: ChessDimensions;
  readonly variant?: ChessVariant;
  readonly number?: number;
}

export function resolveChessConfig(config: ChessGameConfig): ChessGameConfig {
  const { variant = "standard", dimensions = { ...standardDimensions, wrapFiles: false }, fen, number = 518 } = config;
  const { width, height, wrapFiles = false } = dimensions;
  const board = { width, height, wrapFiles };
  const startingPosition = variant === "hexagonal" ? fen
    : fen ?? (variant === "chess960" ? startingFen960(number) : startingFen(board));
  if (startingPosition !== undefined && typeof startingPosition !== "string") throw new Error("Invalid Chess starting FEN.");
  return {
    game: "chess", variant, dimensions: board,
    ...(startingPosition !== undefined && { fen: startingPosition.trim() }),
  };
}

type ChessDecision = Move<{
  squares: VertexList<readonly [number, number]>;
  promotion?: OptionSelection;
  castle?: OptionSelection<"short" | "long">;
  command?: OptionSelection<"claim-draw">;
}> | Move<{ command: OptionSelection<"claim-draw"> }>;
type AvailableMove = MoveChoice<ChessDecision> & { readonly native?: ChessMove };
interface Status {
  readonly result: GameResult | null;
  readonly choices: AvailableMove[];
  readonly canMate: readonly [boolean, boolean];
}
const drawChoice = "claim-draw";
const chessPalette = [
  ...promotionKinds.map(kind => ({
    id: pieceNames[kind],
    label: pieceNames[kind][0].toUpperCase() + pieceNames[kind].slice(1),
  })),
  { id: drawChoice, label: "Claim draw" },
];

function board({ width, height, wrapFiles }: ChessDimensions): ReturnType<typeof graph> {
  const definition = rectangularBoard(width, height, { wrapX: wrapFiles });
  return graph({
    ...definition,
    vertices: definition.vertices.map((vertex, i) => ({ ...vertex, label: squareName(i, width) })),
  });
}

function moveLabel(label: (square: number) => string, move: ChessMove): string {
  if (move.castle) return move.castle.rookFrom > move.from ? "O-O" : "O-O-O";
  const promotion = { [queen]: "Q", [rook]: "R", [bishop]: "B", [knight]: "N" };
  return label(move.from) + "–" + label(move.to)
    + (move.promotion ? "=" + promotion[move.promotion] : "");
}

function choice(position: ChessPosition, move: ChessMove, labelAt: (square: number) => string, declare = false): AvailableMove {
  const alternateCastling = position.variant === "chess960" && move.castle;
  const to = alternateCastling ? alternateCastling.rookFrom : move.to;
  const fields: ChessDecision["fields"] = {
    squares: vertices(move.from, to),
    ...(alternateCastling && { castle: option(to > move.from ? "short" : "long") }),
    ...(move.promotion ? { promotion: option(pieceNames[move.promotion]) } : {}),
    ...(declare ? { command: option(drawChoice) } : {}),
  };
  const vertexCount = position.squares.length;
  const selections = [move.from, to];
  if (move.promotion) selections.push(vertexCount + promotionKinds.findIndex(kind => kind === move.promotion));
  if (declare) selections.unshift(vertexCount + chessPalette.length - 1);
  const label = moveLabel(labelAt, move);
  return { move: { fields }, selections, label: declare ? `Draw claim with ${label}` : label, native: declare ? undefined : move };
}

function drawClaimAvailable(position: ChessPosition, key = repetitionKey(position), halfmoves = position.halfmoves): boolean {
  return halfmoves >= 100 || position.history.filter(previous => previous === key).length >= 3;
}

export function chessRules(
  fen?: string, dimensions: ChessDimensions = standardDimensions, opening: Pick<ChessGameConfig, "variant" | "number"> = {},
): Rules<ChessPosition, AvailableMove> {
  const { variant, number } = opening;
  const hexagonal = variant === "hexagonal";
  if (hexagonal && (fen || !isStandardBoard(dimensions))) throw new Error("Hexagonal Chess uses its own starting board.");
  const first = hexagonal ? startingHexagonalChess()
    : parseFen(fen ?? (variant === "chess960" ? startingFen960(number ?? 518) : startingFen(dimensions)), dimensions, variant);
  const resolved = hexagonal ? hexagonalBoard : board(first);
  const labelAt = (square: number) => resolved.vertices[square].label;
  if (inCheck(first, opposite(first.side))) throw new Error("The side that just moved cannot be in check.");
  const initial: ChessPosition = { ...first, ply: 0, history: [repetitionKey(first)], ending: null };
  const cache = new WeakMap<ChessPosition, Status>();

  function status(position: ChessPosition): Status {
    const cached = cache.get(position);
    if (cached) return cached;
    const moves = position.ending ? [] : legalChessMoves(position);
    let result = position.ending;
    const canMate = moves.length ? matingPossibilities(position, moves) : [false, false] as const;
    if (!result && moves.length === 0) {
      result = inCheck(position)
        ? { kind: "checkmate", winners: [seat(opposite(position.side))], reason: "Checkmate" }
        : { kind: "stalemate", winners: hexagonal ? [seat(opposite(position.side))] : [], reason: "Stalemate" };
    }
    if (!result && !hexagonal && !canMate.some(Boolean)) result = { kind: "dead-position", winners: [], reason: "Dead position" };
    if (!result && position.halfmoves >= 150) result = { kind: "move-limit", winners: [], reason: "Seventy-five moves without a pawn move or capture" };
    const key = position.history.at(-1);
    if (!result && position.history.filter(previous => previous === key).length >= 5) {
      result = { kind: "repetition", winners: [], reason: "Fivefold repetition" };
    }
    const choices = result ? [] : moves.map(move => choice(position, move, labelAt));
    if (!result && drawClaimAvailable(position)) {
      choices.push({
        move: { fields: { command: option(drawChoice) } }, label: "Draw claimed",
        selections: [position.squares.length + chessPalette.length - 1],
      });
    }
    if (!result) {
      const occurrences = new Map<string, number>();
      for (const previous of position.history) occurrences.set(previous, (occurrences.get(previous) ?? 0) + 1);
      for (const move of moves) {
        const next = advanceChess(position, move);
        if (next.halfmoves >= 100 || (occurrences.get(repetitionKey(next)) ?? 0) >= 2) choices.push(choice(position, move, labelAt, true));
      }
    }
    const computed = { result, choices, canMate };
    cache.set(position, computed);
    return computed;
  }

  const input = enumeratedInput(first.squares.length, chessPalette, (position: ChessPosition) => status(position).choices);
  const hasAlgebraic = !hexagonal && isStandardBoard(first);
  const nativeMoves = (position: ChessPosition) => status(position).choices.flatMap(choice => choice.native ? [choice.native] : []);
  const title = hexagonal ? "Hexagonal Chess" : first.variant === "chess960" ? "Chess960" : first.wrapFiles ? "Cylinder Chess"
    : isStandardBoard(first) ? "Chess" : `Chess · ${first.width}×${first.height}`;
  return {
    id: "chess", version: 1, title, board: resolved,
    seats: ["White", "Black"], colors: ["#f5f4ee", "#262a33", "#2e6956"], palette: chessPalette,
    ...(first.wrapFiles && { markers: [{
      vertices: first.squares.flatMap((_, i) => i % first.width === 0 || i % first.width === first.width - 1 ? [i] : []),
      color: 2, label: "Wraparound file",
    }] }),
    initial: () => initial,
    view(position): PositionView {
      const { result } = status(position);
      return {
        actor: result ? null : seat(position.side), ply: position.ply, result,
        ...(inCheck(position) && { notice: "Check" }),
        pieces: position.squares.map(piece => piece ? { kind: pieceNames[Math.abs(piece)], color: piece > 0 ? 0 : 1 } : null),
        ...(hexagonal && result?.kind === "stalemate" && { scores: position.side > 0 ? [.25, .75] : [.75, .25] }),
      };
    },
    input,
    ...(hasAlgebraic && {
      readNotation(position: ChessPosition, text: string) {
        const token = normalizeAlgebraic(text);
        const moves = nativeMoves(position);
        const matches = status(position).choices.filter(({ native }) => native
          && normalizeAlgebraic(algebraicMove(position, native, moves)) === token);
        if (matches.length !== 1) throw new Error(`No unique legal Chess move matches ${text}.`);
        return matches[0].move;
      },
      transitionLabel(position: ChessPosition, next: ChessPosition, { native }: AvailableMove) {
        return native ? algebraicMove(position, native, nativeMoves(position)) + checkSuffix(next) : undefined;
      },
    }),
    play(position, selection) {
      if (!selection.native) return { ...position, ending: { kind: "claim", winners: [], reason: "Draw claimed" } };
      const next = advanceChess(position, selection.native);
      return { ...next, ply: position.ply + 1, history: [...position.history, repetitionKey(next)], ending: null };
    },
    resign(position, player) {
      if (status(position).result || (player !== 0 && player !== 1)) throw new Error("That seat cannot resign.");
      const ending: GameResult = status(position).canMate[1 - player] ? { kind: "resignation", winners: [1 - player], reason: "Resignation" }
        : { kind: "resignation", winners: [], reason: "Resignation without a possible mate" };
      return { ...position, ending };
    },
    timeout(position, player) {
      const winner = 1 - player;
      const side = winner === 0 ? 1 : -1;
      const canMate = status(position).canMate[winner];
      const bareKing = !hasNonKing(position, side);
      return {
        ...position,
        ending: canMate ? { kind: "timeout", winners: [winner], reason: "Time expired" }
          : { kind: "timeout", winners: [], reason: bareKing ? "Time expired against a bare king" : "Time expired without a possible mate" },
      };
    },
    agreeDraw(position) {
      return { ...position, ending: { kind: "agreement", winners: [], reason: "Draw by agreement" } };
    },
    lastVertices(move) {
      if (move.fields.command || !("squares" in move.fields)) return [];
      const selection = move.fields.squares;
      if (!move.fields.castle) return selection.ids;
      const [from, to] = selection.ids;
      const line = first.castleLines.find(line => line.from === from && line.rookFrom === to);
      return line ? [...new Set([line.from, line.to, line.rookFrom, line.rookTo])] : selection.ids;
    },
  };
}
