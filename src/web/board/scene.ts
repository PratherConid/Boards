import type { VertexId } from "../../core/board.js";
import type { PieceView, PositionView, Rules } from "../../core/rules.js";
import type { Vec3 } from "./geometry.js";
import type { BoardLayout, ProjectionMatrix } from "./layout.js";
import type { BoardMesh } from "./meshes.js";

export type BoardInfo = Pick<Rules<unknown>, "title" | "board" | "seats" | "colors" | "markers">;
export type BoardPosition = PositionView & { readonly lastVertices: readonly VertexId[] };
type Rgb = readonly [number, number, number];

export interface BoardBitmap {
  readonly size: number;
  readonly pixels: Uint8ClampedArray<ArrayBuffer>;
}

export type BoardGraphic = string | BoardBitmap;

export interface BoardInstance {
  readonly mesh: BoardMesh;
  readonly at: Vec3;
  readonly axes: readonly [Vec3, Vec3, Vec3];
  readonly color: string;
  readonly vertex?: VertexId;
  readonly onlyPick?: boolean;
  readonly overlay?: boolean;
  readonly graphic?: BoardGraphic;
  readonly sectors?: {
    readonly fractions: readonly [number, number];
    readonly colors: readonly [Rgb, Rgb];
  };
}

export interface BoardView {
  readonly position: BoardPosition;
  readonly enabled: readonly VertexId[];
  readonly selected: readonly VertexId[];
  readonly focus?: VertexId;
}

export interface BoardFrame {
  readonly instances: readonly BoardInstance[];
  readonly anchors: readonly Vec3[];
  readonly animating?: boolean;
}

export interface BoardBase {
  readonly layout: BoardLayout;
  readonly base: readonly BoardInstance[];
  readonly pointName: "squares" | "cells" | "vertices";
}

export interface PreparedBoard extends BoardBase {
  readonly backgroundColor?: string;
  readonly graphics?: readonly BoardGraphic[];
  frame(view: BoardView, now: number): BoardFrame;
  positionChanged?(previous: BoardPosition | undefined, current: BoardPosition, now: number): void;
  describePiece?(piece: PieceView): string | undefined;
}

export type PrepareBoard = (info: BoardInfo, projection?: ProjectionMatrix) => PreparedBoard;

export interface BoardPresenter {
  readonly prepare: PrepareBoard;
  readonly editableProjection?: true;
}
