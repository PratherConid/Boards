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
}

export function intersectionScene(
  layout: BoardLayout, view: BoardView, drawVertex?: DrawVertex, marks: Omit<VertexMarks, "showLegal"> = {},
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
  { ringRadius = .49, ringLift = .09, showLegal = true }: VertexMarks = {},
): BoardFrame {
  const instances: BoardInstance[] = [], anchors: Vec3[] = [];
  const legal = new Set(showLegal ? enabled : []), draft = new Set(selected);
  const highlighted = new Set(position.highlighted), last = new Set(position.lastVertices);
  for (const [id, at] of points.entries()) {
    const piece = position.pieces[id];
    const geometry = drawVertex(at, id, piece);
    instances.push(...geometry);
    anchors.push(geometry[0]?.at ?? at);
    const color = focus === id ? "#226aa2" : draft.has(id) ? "#1c775d" : highlighted.has(id) ? "#d16b38"
      : last.has(id) ? "#d39945" : undefined;
    if (color) {
      instances.push({ ...shape("ring", lift(at, ringLift * s), ringRadius * s, ringRadius * s, .34 * s, color), overlay: true });
    } else if (!piece && legal.has(id)) {
      instances.push({ ...shape("rod", lift(at, .041 * s), .074 * s, .074 * s, .022 * s, "#4a7962"), overlay: true });
    }
  }
  return { instances, anchors };
}
