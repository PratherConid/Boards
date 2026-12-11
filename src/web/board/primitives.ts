import type { VertexId } from "../../core/board.js";
import { add, cross, length, scale, sub, unit, type Vec3 } from "./geometry.js";
import type { BoardMesh } from "./meshes.js";
import type { BoardInstance } from "./scene.js";

export const lift = (at: Vec3, z: number): Vec3 => add(at, [0, 0, z]);

export function shape(
  mesh: BoardMesh, at: Vec3, x: number, y: number, z: number, color: string, vertex?: VertexId,
): BoardInstance {
  return { mesh, at, axes: [[x, 0, 0], [0, y, 0], [0, 0, z]], color, vertex };
}

export function text(at: Vec3, radius: number, glyph: string, color: string): BoardInstance {
  return { ...shape("quad", at, radius, radius, radius, color), graphic: glyph, overlay: true };
}

export function line(a: Vec3, b: Vec3, width: number, color: string): BoardInstance {
  const direction = sub(b, a), axis = unit(direction);
  const side = unit(cross(Math.abs(axis[2]) > .9 ? [0, 1, 0] : [0, 0, 1], axis));
  return { mesh: "rod", at: scale(add(a, b), .5), color,
    axes: [scale(side, width), scale(cross(axis, side), width), scale(axis, length(direction) / 2)] };
}
