import type { BoardGraph, VertexId } from "./board.js";
import type { ChanceRules } from "./chance.js";
import type { ActionId, Move, MoveInput, MoveOption } from "./move.js";

export interface PieceView {
  readonly kind: string;
  readonly color: number;
  readonly label?: string;
  readonly proportions?: readonly [number, number];
}

export interface GameResult {
  readonly winners: readonly number[];
  readonly reason: string;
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
  readonly inCheck?: boolean;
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

export interface Rules<Position> {
  readonly id: string;
  readonly version: number;
  readonly title: string;
  readonly boardStyle: "squares" | "graph" | "hexes";
  readonly board: BoardGraph;
  readonly seats: readonly string[];
  readonly colors: readonly string[];
  readonly palette: readonly MoveOption[];
  readonly markers?: readonly VertexMarker[];
  readonly hexTiles?: { readonly orientation: "point" | "flat"; readonly colors?: readonly string[] };
  readonly settings?: readonly { readonly label: string; readonly value: string }[];
  initial(): Position;
  view(position: Position): PositionView;
  readonly input: MoveInput<Position>;
  readonly chance?: ChanceRules<Position>;
  preview?(position: Position, prefix: readonly ActionId[]): readonly (PieceView | null)[] | undefined;
  play(position: Position, move: Move): Position;
  resign(position: Position, seat: number): Position;
  timeout?(position: Position, seat: number): Position;
  agreeDraw?(position: Position): Position;
  forcedMove?(position: Position): Move | undefined;
  retainedResignations?(previous: Position, target: Position): readonly number[];
  lastVertices?(move: Move): readonly VertexId[];
  transitionLabel?(before: Position, after: Position, move: Move): string | undefined;
  readNotation?(position: Position, text: string): Move;
}
