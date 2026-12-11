import type { Vertex } from "../core/board.js";
import type { Point } from "./board-geometry.js";

type Vector3 = readonly [number, number, number];
export type Orientation = readonly [number, number, number, number];
export const frontView: Orientation = [1, 0, 0, 0];
export const stoneRadius = .42;
export const stoneDepthOffset = .1 * stoneRadius;

interface SpatialLayout {
  readonly points: readonly Vector3[];
  readonly dmax: number;
  readonly fit: number;
}

export interface SpatialView {
  readonly orientation: Orientation;
  readonly zoom: number;
  readonly pan: Point;
  readonly flipped: boolean;
}

export interface ProjectedVertex {
  readonly center: Point;
  readonly depth: number;
  readonly radius: number;
}

// Goes' default camera and embedding projection. Each group of three extra axes
// contributes to the same screen axes, at half the weight of the preceding group.
export function spatialLayout(vertices: readonly Vertex[]): SpatialLayout {
  let largest = 0;
  for (const { position } of vertices) for (const value of position) largest = Math.max(largest, Math.abs(value));
  const unit = largest >= 1e100 || (largest > 0 && largest < 1e-100) ? largest : 1;
  const points = vertices.map(({ position }) => {
    const point: [number, number, number] = [0, 0, 0];
    for (let i = 0; i < position.length; i++) point[i % 3] += position[i] / unit * 2 ** -Math.floor(i / 3);
    return point;
  });
  const dmax = points.reduce((distance, point) => Math.max(distance, Math.hypot(...point)), 0) || 1;
  const extent = points.reduce((bound, [x, y, z]) =>
    Math.max(bound, (Math.max(Math.abs(x), Math.abs(y)) + 1) * perspective(z, dmax)), 0);
  return { points, dmax, fit: extent > 0 ? .45 / extent : 1 };
}

function perspective(depth: number, dmax: number): number {
  return Math.sqrt(3) / (3 * dmax - depth);
}

export function spatialOpacity(depth: number, dmax: number): number {
  return Math.max(0, 1 + Math.min(depth, 0) * .8 / dmax);
}

export function orbitView([w, x, y, z]: Orientation, dx: number, dy: number): Orientation {
  const length = Math.hypot(dx, dy);
  if (!length) return [w, x, y, z];
  const angle = length * Math.PI / 1200;
  const a = Math.cos(angle), b = -dy * Math.sin(angle) / length, c = -dx * Math.sin(angle) / length;
  // Compose a rotation in the camera's local right/up plane.
  const rotation = [w * a - x * b - y * c, w * b + x * a - z * c,
    w * c + y * a + z * b, z * a + x * c - y * b] as const;
  const norm = Math.hypot(...rotation);
  return [rotation[0] / norm, rotation[1] / norm, rotation[2] / norm, rotation[3] / norm];
}

export function projectSpatial(layout: SpatialLayout, view: SpatialView, width: number, height: number): ProjectedVertex[] {
  // Use the inverse camera rotation to express points in camera coordinates.
  const [w, qx, qy, qz] = view.orientation;
  const x = -qx, y = -qy, z = -qz;
  const matrix = [
    [1 - 2 * (y * y + z * z), 2 * (x * y - w * z), 2 * (x * z + w * y)],
    [2 * (x * y + w * z), 1 - 2 * (x * x + z * z), 2 * (y * z - w * x)],
    [2 * (x * z - w * y), 2 * (y * z + w * x), 1 - 2 * (x * x + y * y)],
  ];
  const cell = layout.fit * view.zoom * Math.min(width, height);
  const originX = width / 2 + view.pan[0], originY = height / 2 + view.pan[1];
  const direction = view.flipped ? -1 : 1;
  return layout.points.map(([px, py, pz]) => {
    const [horizontal, vertical, depth] = matrix.map(row => row[0] * px + row[1] * py + row[2] * pz);
    const scale = cell * perspective(depth, layout.dmax);
    return { center: [originX + direction * horizontal * scale, originY - direction * vertical * scale],
      depth, radius: scale * stoneRadius };
  });
}
