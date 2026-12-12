import type { PieceView } from "../../core/rules.js";
import type { Vec3 } from "./geometry.js";
import type { BoardLayout } from "./layout.js";
import { intersectionTarget } from "./pieces.js";
import { lift, shape } from "./primitives.js";
import type { BoardFrame, BoardInstance, BoardView } from "./scene.js";

type DrawVertex = (at: Vec3, id: number, piece: PieceView | null) => readonly BoardInstance[];

interface VertexMarks {
  readonly ringRadius?: number;
  readonly ringLift?: number;
  readonly showLegal?: boolean;
  readonly dotRadius?: number;
  readonly legalColor?: string;
  readonly occupiedMarker?: "ring" | "squareCorners";
}

export const squareMoveMarks = { ringRadius: .48, dotRadius: .148 } as const;

export function intersectionScene(
  layout: BoardLayout, view: BoardView, drawVertex?: DrawVertex, marks: Pick<VertexMarks, "ringRadius" | "ringLift"> = {},
): BoardFrame {
  return vertexScene(layout, view, (at, id, piece) => {
    const geometry = drawVertex?.(at, id, piece) ?? [];
    if (piece) return geometry;
    const target = intersectionTarget(at, id, layout.spacing);
    return geometry.length ? [...geometry, target] : [target];
  }, { ...marks, showLegal: false });
}

export function vertexScene(
  { points, spacing: s }: BoardLayout, { position, enabled, selected, focus }: BoardView,
  drawVertex: DrawVertex,
  { ringRadius = .49, ringLift = .09, showLegal = true, dotRadius = .074,
    legalColor = "#4a7962", occupiedMarker }: VertexMarks = {},
): BoardFrame {
  const instances: BoardInstance[] = [], anchors: Vec3[] = [];
  const legal = new Set(showLegal ? enabled : []), draft = new Set(selected);
  const highlighted = new Set(position.highlighted);
  for (const [id, at] of points.entries()) {
    const piece = position.pieces[id];
    const geometry = drawVertex(at, id, piece);
    instances.push(...geometry);
    anchors.push(geometry[0]?.at ?? at);
    const marker = showLegal && piece && (piece.captureTarget || legal.has(id)) ? occupiedMarker : undefined;
    const color = focus === id ? "#226aa2" : draft.has(id) ? "#1c775d" : highlighted.has(id) ? "#d16b38"
      : marker === "ring" ? legalColor : undefined;
    if (color) {
      instances.push({ ...shape("ring", lift(at, ringLift * s), ringRadius * s, ringRadius * s, .34 * s, color), overlay: true });
    } else if (marker === "squareCorners") {
      instances.push({ ...shape(marker, lift(at, .004 * s), s / 2, s / 2, s, legalColor), overlay: true });
    }
    // A jump can land back on a square already marked as part of the draft.
    if (!piece && legal.has(id)) {
      instances.push({ ...shape("circle", lift(at, .041 * s), dotRadius * s, dotRadius * s, s, legalColor), overlay: true });
    }
  }
  return { instances, anchors };
}
