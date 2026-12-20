import type { ActionId, Move, MoveChoice, MoveInput } from "./move.js";
import type { BoardView, GameResult, Initialization, ModelTarget, StoredPosition } from "./views.generated.js";

export {
  terminationKinds, type BoardView, type EvaluatorInfo, type GameResult, type ModelTarget, type PieceView, type PositionStatus,
} from "./views.generated.js";

export type RulePosition = Pick<StoredPosition, "ply" | "resigned" | "status">;

export function outcomeOf({ winners }: GameResult): "win" | "tie" | "draw" {
  return winners.length === 1 ? "win" : winners.length ? "tie" : "draw";
}

export type PositionSummary = Pick<RulePosition, "ply" | "resigned"> & {
  readonly actor: number | null;
  readonly result: GameResult | null;
};

export type PositionView = PositionSummary & BoardView;

export type RuleEvent =
  | { readonly kind: "move"; readonly actor: number; readonly move: Move; readonly automatic?: boolean }
  | { readonly kind: "resign"; readonly actor: number }
  | { readonly kind: "timeout"; readonly actor: number }
  | { readonly kind: "draw" }
  | { readonly kind: "chance"; readonly outcome: string };

export interface Transition<Position> {
  readonly position: Position;
  readonly event: RuleEvent;
  readonly label: string;
}

export type GameInfo = Omit<Initialization<unknown>, "features" | "metadata" | "resolved" | "root">;

export type Rules<Position extends RulePosition, Definition = unknown> = GameInfo & RuleOperations<Position> & {
  readonly resolved: Definition;
};

export interface RuleOperations<Position extends RulePosition> {
  readonly initial: Position;
  readonly allowAgreedDraw: boolean;
  matchModels(id: string, targets: readonly ModelTarget[]): readonly boolean[];
  /** Undo speculative positions if replay or an automatic continuation fails. */
  checkpoint(): Position;
  rollback(checkpoint: Position): void;
  apply(position: Position, event: RuleEvent): Transition<Position>;
  /** Sample a complete decision without changing the position. */
  randomMove(position: Position, seed: number): Move | null;
  view(position: Position): BoardView;
  input(position: Position): MoveInput;
  preview?(position: Position, prefix: readonly ActionId[]): BoardView["pieces"] | undefined;
  retainedResignations?(previous: Position, target: Position): readonly number[];
  readNotation?(position: Position, text: string): Move;
}
