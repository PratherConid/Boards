import type { BoardGraph, VertexId } from "./board.js";
import type { ChanceRules } from "./chance.js";
import type { ActionId, MoveChoice, MoveInput, MoveOption } from "./move.js";

export interface PieceView {
  readonly kind: string;
  readonly color: number;
  readonly label?: string;
  readonly proportions?: readonly [number, number];
  /** A legal next selection can capture this piece, even if it lands elsewhere. */
  readonly captureTarget?: boolean;
}

export const terminationKinds = [
  "goal", "checkmate", "stalemate", "dead-position", "no-moves", "board-full", "passes", "score",
  "move-limit", "repetition", "claim", "agreement", "resignation", "timeout", "forfeit", "recorded",
] as const;

export interface GameResult {
  readonly kind: typeof terminationKinds[number];
  /** The winning seats share first place. An empty list denotes a draw. */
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
  readonly faces: readonly { readonly vertices: readonly VertexId[]; readonly color: number }[];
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
  readonly highlighted?: readonly VertexId[];
  readonly decoration?: BoardDecoration;
}

export interface VertexMarker {
  readonly vertices: readonly VertexId[];
  readonly label: string;
  readonly color: number;
}

export interface Rules<Position, Choice extends MoveChoice = MoveChoice> {
  readonly id: string;
  readonly version: number;
  readonly title: string;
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
