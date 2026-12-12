import type { BoardLayout } from "./layout.js";
import { lift, shape } from "./primitives.js";
import type { BoardInstance, BoardView } from "./scene.js";

export type VertexHighlight = (id: number, color: string) => readonly BoardInstance[];

const ringRadius = .49;
const thicknessScale = .34;

export function flatRing({ points, spacing: s }: BoardLayout, { radius = ringRadius, height = .09 } = {}): VertexHighlight {
  return (id, color) => [{
    ...shape("ring", lift(points[id], height * s), radius * s, radius * s, thicknessScale * s, color),
    overlay: true,
  }];
}

export function spatialRings({ points, spacing }: BoardLayout): VertexHighlight {
  const r = ringRadius * spacing, t = thicknessScale * spacing;
  // The mesh lies in its local XY plane. Its third axis controls the tube thickness.
  const planes: BoardInstance["axes"][] = [
    [[r, 0, 0], [0, r, 0], [0, 0, t]],
    [[0, r, 0], [0, 0, r], [t, 0, 0]],
    [[0, 0, r], [r, 0, 0], [0, t, 0]],
  ];
  return (id, color) => planes.map(axes => ({ mesh: "ring", at: points[id], axes, color, overlay: true }));
}

export function selectionMarks({ selected, focus }: BoardView, highlight: VertexHighlight) {
  const ids = new Set(selected);
  if (focus !== undefined) ids.delete(focus);
  return { highlight, selection: [...ids].flatMap(id => highlight(id, "#1c775d")) };
}

export function tileMoveMarks(layout: BoardLayout, radius = .48) {
  return { highlight: flatRing(layout, { radius }), dotRadius: .148 };
}
