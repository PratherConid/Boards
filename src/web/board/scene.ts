import type { VertexId, VertexIndex } from "../../core/board.js";
import type { GameInfo, PieceView, PositionView } from "../../core/rules.js";
import type { Vec3 } from "./geometry.js";
import type { BoardLayout, ProjectionMatrix } from "./layout.js";
import type { BoardMesh } from "./meshes.js";

export type BoardInfo = Pick<GameInfo, "id" | "title" | "board" | "seats" | "colors" | "markers" | "metadata">;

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
  /** Visual only. Translucent overlays blend after solid geometry without writing depth. */
  readonly overlay?: boolean | "translucent";
  readonly graphic?: BoardGraphic;
  /** Face the camera at the projected anchor. Depth is the front offset in board units. */
  readonly billboardDepth?: number;
}

/** The presenter defines the choices. Each viewport remembers its own selection.
 * The first option is the default, including for setup previews. */
export interface DisplayChoice {
  readonly label: string;
  readonly options: readonly { readonly label: string }[];
}

export interface DisplayPreferences {
  readonly display?: ReadonlyMap<DisplayChoice, number>;
}

export function displayOption<T extends DisplayChoice>(view: DisplayPreferences, choice: T): T["options"][number] {
  return choice.options[view.display?.get(choice) ?? 0];
}

/** The viewed position plus the current interaction state for a presenter. */
export interface BoardFrameInput extends DisplayPreferences {
  readonly position: PositionView;
  readonly enabled: readonly VertexIndex[];
  readonly selected: readonly VertexIndex[];
  readonly focus?: VertexIndex;
  /** Per-vertex color and support among the sampled positions. */
  readonly control?: readonly (readonly [color: number, support: number] | null)[];
}

export interface BoardFrame {
  readonly instances: readonly BoardInstance[];
  readonly anchors: readonly Vec3[];
  readonly animating?: boolean;
}

export interface BoardBase {
  readonly layout: BoardLayout;
  readonly base: readonly BoardInstance[];
  readonly pointName: "squares" | "cells" | "vertices" | "intersections";
}

export interface PreparedBoard extends BoardBase {
  readonly backgroundColor?: string;
  readonly graphics?: readonly BoardGraphic[];
  frame(view: BoardFrameInput, now: number): BoardFrame;
  positionChanged?(previous: PositionView | undefined, current: PositionView, now: number): void;
  describePiece?(piece: PieceView): string | undefined;
  annotateVertices?(position: PositionView, add: (vertex: VertexIndex, text: string) => void): void;
}

export type PrepareBoard = (info: BoardInfo, projection?: ProjectionMatrix) => PreparedBoard;

export interface BoardPresenter {
  /** A change of preparation function replaces the static surface and pick geometry. */
  readonly prepare: PrepareBoard;
  readonly displayChoices?: readonly DisplayChoice[];
  readonly editableProjection?: boolean;
}
