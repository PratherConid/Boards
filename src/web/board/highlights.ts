import type { BoardLayout } from "./layout.js";
import { lift, shape } from "./primitives.js";
import type { BoardFrameInput, BoardInstance } from "./scene.js";

export type VertexHighlight = (id: number, color: string) => BoardInstance;

interface RingOptions {
  readonly radius?: number;
  readonly billboardDepth?: number;
}

export function flatRing(
  { points, spacing, spatial }: BoardLayout,
  { radius = .49, billboardDepth = spatial ? 0 : undefined }: RingOptions = {},
): VertexHighlight {
  const r = radius * spacing;
  return (id, color) => {
    // Only board-aligned rings need clearance along the board's Z axis.
    const at = billboardDepth === undefined ? lift(points[id], .09 * spacing) : points[id];
    return { ...shape("ring", at, r, r, r, color), billboardDepth, overlay: true };
  };
}

export function selectionMarks({ selected, focus }: BoardFrameInput, highlight: VertexHighlight) {
  const ids = new Set(selected);
  if (focus !== undefined) ids.delete(focus);
  return { highlight, selection: [...ids].map(id => highlight(id, "#1c775d")) };
}

export function tileMoveMarks(layout: BoardLayout, radius = .48) {
  return { highlight: flatRing(layout, { radius }), dotRadius: .148 };
}
