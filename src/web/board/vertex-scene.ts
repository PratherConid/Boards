import type { PieceView } from "../../core/rules.js";
import type { Vec3 } from "./geometry.js";
import type { VertexHighlight } from "./highlights.js";
import type { BoardLayout } from "./layout.js";
import { intersectionTarget } from "./pieces.js";
import { lift, shape } from "./primitives.js";
import type { BoardFrame, BoardFrameInput, BoardInstance } from "./scene.js";

type DrawVertex = (at: Vec3, id: number, piece: PieceView | null) => readonly BoardInstance[];

interface VertexMarks {
  readonly highlight: VertexHighlight;
  /** A game-specific mark that can coexist with keyboard focus. */
  readonly positionHighlight?: (id: number) => BoardInstance;
  readonly selection: readonly BoardInstance[];
  readonly showLegal?: boolean;
  readonly dotRadius?: number;
  readonly legalColor?: string;
  readonly occupiedMarker?: "highlight" | "squareCorners";
}

export function intersectionScene(
  layout: BoardLayout, view: BoardFrameInput, marks: VertexMarks, drawVertex?: DrawVertex,
): BoardFrame {
  return vertexScene(layout, view, (at, id, piece) => {
    const geometry = drawVertex?.(at, id, piece) ?? [];
    if (piece) return geometry;
    const target = intersectionTarget(at, id, layout.spacing);
    return geometry.length ? [...geometry, target] : [target];
  }, { ...marks, showLegal: false });
}

export function vertexScene(
  { points, spacing: s }: BoardLayout, { position, enabled, focus }: BoardFrameInput,
  drawVertex: DrawVertex, marks: VertexMarks,
): BoardFrame {
  const { selection, showLegal = true, dotRadius = .074, legalColor = "#4a7962", occupiedMarker } = marks;
  const instances = [...selection], anchors: Vec3[] = [];
  const legal = new Set(showLegal ? enabled : []);
  const highlighted = marks.positionHighlight ? undefined : new Set(position.highlighted);
  if (marks.positionHighlight) {
    for (const id of position.highlighted ?? []) instances.push(marks.positionHighlight(id));
  }
  for (const [id, at] of points.entries()) {
    const piece = position.pieces[id];
    const geometry = drawVertex(at, id, piece);
    instances.push(...geometry);
    anchors.push(geometry[0]?.at ?? at);
    const marker = showLegal && piece && (piece.captureTarget || legal.has(id)) ? occupiedMarker : undefined;
    const color = focus === id ? "#226aa2" : highlighted?.has(id) ? "#d16b38"
      : marker === "highlight" ? legalColor : undefined;
    if (color) {
      instances.push(marks.highlight(id, color));
    } else if (marker === "squareCorners") {
      instances.push({ ...shape(marker, lift(at, .004 * s), s / 2, s / 2, s, legalColor), overlay: true });
    }
    if (!piece && legal.has(id)) {
      instances.push({ ...shape("circle", lift(at, .041 * s), dotRadius * s, dotRadius * s, s, legalColor), overlay: true });
    }
  }
  return { instances, anchors };
}
