import type { BoardGraph, VertexIndex } from "./board.js";
import type { ChanceRules } from "./chance.js";
import type { ActionId, MoveChoice, MoveInput, MoveOption } from "./move.js";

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

export interface PositionView {
  readonly actor: number | null;
  readonly pieces: readonly (PieceView | null)[];
  readonly ply: number;
  readonly result: GameResult | null;
  readonly scores?: readonly number[];
  readonly captures?: readonly number[];
  readonly territory?: readonly number[];
  readonly resigned?: readonly number[];
  readonly seatColors?: readonly number[];
  readonly notice?: string;
  readonly details?: readonly string[];
  readonly highlighted?: readonly VertexIndex[];
  readonly decoration?: BoardDecoration;
}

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

export interface Rules<Position, Choice extends MoveChoice = MoveChoice> {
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
  initial(): Position;
  /** Undo speculative positions if replay or an automatic continuation fails. */
  checkpoint(): number;
  rollback(checkpoint: number): void;
  /** Replay can check the turn without projecting every piece. */
  actor(position: Position): number | null;
  /** Sample a complete decision without changing the position. */
  randomMove(position: Position, seed: number): Choice["move"] | null;
  view(position: Position): PositionView;
  readonly input: MoveInput<Position, Choice>;
  readonly chance?: ChanceRules<Position>;
  preview?(position: Position, prefix: readonly ActionId[]): readonly (PieceView | null)[] | undefined;
  play(position: Position, choice: Choice): Position;
  resign(position: Position, seat: number): Position;
  timeout(position: Position, seat: number): Position;
  agreeDraw?(position: Position): Position;
  forcedMove?(position: Position): Choice["move"] | undefined;
  retainedResignations?(previous: Position, target: Position): readonly number[];
  transitionLabel?(before: Position, after: Position, choice: Choice): string | undefined;
  readNotation?(position: Position, text: string): Choice["move"];
}
