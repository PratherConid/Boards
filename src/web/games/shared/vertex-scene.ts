import type { PieceView } from "../../../core/rules.js";
import type { Vec3 } from "../../board/geometry.js";
import type { BoardLayout } from "../../board/layout.js";
import { lift, shape } from "../../board/primitives.js";
import type { BoardFrame, BoardInstance, BoardView } from "../../board/scene.js";

interface VertexMarks {
  readonly ringRadius?: number;
  readonly ringLift?: number;
  readonly showLegal?: boolean;
}

export function vertexScene(
  { points, spacing: s }: BoardLayout, { position, enabled, selected, focus }: BoardView,
  drawVertex: (at: Vec3, id: number, piece: PieceView | null) => readonly BoardInstance[],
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
