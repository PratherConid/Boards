import type { Vec3 } from "../../board/geometry.js";
import { lift, shape, text } from "../../board/primitives.js";
import type { BoardInstance } from "../../board/scene.js";

export function graphStone(at: Vec3, id: number, spacing: number, color: string): BoardInstance {
  const radius = .41 * spacing;
  return shape("sphere", at, radius, radius, radius, color, id);
}

export function intersectionTarget(at: Vec3, id: number, s: number): BoardInstance {
  return { ...shape("pickSphere", at, .38 * s, .38 * s, .27 * s, "#594932", id), onlyPick: true };
}

interface DiscOptions {
  readonly radius?: number;
  readonly glyph?: string;
  readonly ink?: string;
}

export function disc(
  at: Vec3, id: number, s: number, color: string, { radius = .37, glyph, ink }: DiscOptions = {},
): BoardInstance[] {
  const height = s * (glyph ? .138 : .092);
  const center = lift(at, height + .006 * s);
  const model = shape("disc", center, radius * s, radius * s, height, color, id);
  return glyph ? [model, text(lift(center, height + .004 * s), .33 * s, glyph, ink ?? "#fff8e4")] : [model];
}
