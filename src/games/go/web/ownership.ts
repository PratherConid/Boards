import type { Vec3 } from "../../../web/board/geometry.js";
import { shape } from "../../../web/board/primitives.js";
import type { BoardInstance } from "../../../web/board/scene.js";

/** A small square stays distinct from stones and never changes picking. */
export function ownershipMark(at: Vec3, site: number, spacing: number, colors: readonly string[],
  control?: readonly [number, number] | null): BoardInstance[] {
  if (!control) return [];
  const [color, support] = control;
  const half = spacing * (.08 + .26 * (support - .5));
  return [{ ...shape("quad", at, half, half, half, colors[color], site), billboardDepth: .04 * spacing }];
}
