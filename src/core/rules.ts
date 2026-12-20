import type { BoardGraph, VertexIndex } from "./board.js";
import type { ChanceOutcome } from "./chance.js";
import type { ActionId, Move, MoveChoice, MoveInput, MoveOption } from "./move.js";

export interface PieceView {
  readonly kind: string;
  readonly color: number;
  readonly label?: string;
  /** Short glyph for a game-defined piece without built-in artwork. */
  readonly symbol?: string;
  /** A legal next selection can capture this piece, even if it lands elsewhere. */
  readonly captureTarget?: boolean;
}

export const terminationKinds = [
  "goal", "checkmate", "king-capture", "stalemate", "dead-position", "no-moves", "board-full", "passes", "score",
  "move-limit", "repetition", "claim", "agreement", "resignation", "timeout", "forfeit", "recorded",
] as const;

export interface GameResult {
  readonly kind: typeof terminationKinds[number];
  /** The winning seats share first place. A draw or a solo resignation has no winner. */
  readonly winners: readonly number[];
  readonly margin?: number;
  /** Display text only. */
  readonly reason: string;
}

export function outcomeOf({ winners }: GameResult): "win" | "tie" | "draw" {
  return winners.length === 1 ? "win" : winners.length ? "tie" : "draw";
}

export interface BoardDecoration {
  readonly edgeColors: readonly (number | null)[];
  readonly faces: readonly { readonly vertices: readonly VertexIndex[]; readonly color: number }[];
}

export interface PositionSummary {
  readonly actor: number | null;
  readonly result: GameResult | null;
  readonly ply: number;
  readonly resigned: readonly number[];
}

export interface BoardView {
  readonly pieces: readonly (PieceView | null)[];
  readonly scores?: readonly number[];
  readonly captures?: readonly number[];
  readonly territory?: readonly number[];
  readonly seatColors?: readonly number[];
  readonly notice?: string;
  readonly details?: readonly string[];
  readonly highlighted?: readonly VertexIndex[];
  readonly decoration?: BoardDecoration;
}

export type PositionView = PositionSummary & BoardView;

export interface VertexMarker {
  readonly vertices: readonly VertexIndex[];
  readonly label: string;
  readonly color: number;
}

/** Game-scoped evaluator IDs. The first entry is the checkpoint-free fallback. */
export interface EvaluatorInfo {
  readonly id: string;
  readonly label: string;
  readonly encoder?: string;
  /** Opaque game-specific configuration and tensor contract. */
  readonly key?: string;
}

export type PositionStatus =
  | { readonly kind: "decision"; readonly actor: number }
  | { readonly kind: "forced"; readonly actor: number; readonly choice: MoveChoice }
  | { readonly kind: "chance"; readonly outcomes: readonly ChanceOutcome[] }
  | { readonly kind: "terminal"; readonly result: GameResult };

export type RuleEvent =
  | { readonly kind: "move"; readonly actor: number; readonly move: Move; readonly automatic?: boolean }
  | { readonly kind: "resign"; readonly actor: number }
  | { readonly kind: "timeout"; readonly actor: number }
  | { readonly kind: "draw" }
  | { readonly kind: "chance"; readonly outcome: string };

export interface RulePosition extends Pick<PositionSummary, "ply" | "resigned"> {
  readonly status: PositionStatus;
}

export interface Transition<Position> {
  readonly position: Position;
  readonly event: RuleEvent;
  readonly label: string;
}

export interface GameInfo {
  readonly id: string;
  readonly version: number;
  readonly title: string;
  readonly samplers: readonly string[];
  readonly evaluators: readonly EvaluatorInfo[];
  readonly board: BoardGraph;
  readonly seats: readonly string[];
  readonly colors: readonly string[];
  readonly palette: readonly MoveOption[];
  readonly markers?: readonly VertexMarker[];
  readonly settings?: readonly { readonly label: string; readonly value: string }[];
}

export type Rules<Position extends RulePosition, Definition = unknown> = GameInfo & RuleOperations<Position> & {
  readonly resolved: Definition;
};

export interface RuleOperations<Position extends RulePosition> {
  readonly initial: Position;
  readonly allowAgreedDraw: boolean;
  /** Undo speculative positions if replay or an automatic continuation fails. */
  checkpoint(): Position;
  rollback(checkpoint: Position): void;
  apply(position: Position, event: RuleEvent): Transition<Position>;
  /** Sample a complete decision without changing the position. */
  randomMove(position: Position, seed: number): Move | null;
  view(position: Position): BoardView;
  input(position: Position): MoveInput;
  preview?(position: Position, prefix: readonly ActionId[]): readonly (PieceView | null)[] | undefined;
  retainedResignations?(previous: Position, target: Position): readonly number[];
  readNotation?(position: Position, text: string): Move;
}
