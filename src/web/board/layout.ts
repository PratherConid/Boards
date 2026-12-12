import type { BoardGraph } from "../../core/board.js";
import { add, cross, dot, length, scale, sub, unit, type Vec3 } from "./geometry.js";

export interface BoardLayout {
  readonly points: readonly Vec3[];
  readonly spacing: number;
  readonly bounds: Vec3;
  readonly spatial: boolean;
}

export type ProjectionMatrix = readonly [readonly number[], readonly number[], readonly number[]];

export function defaultProjection(dimensions: number): ProjectionMatrix {
  const row = (axis: number) => Array.from({ length: dimensions }, (_, dimension) =>
    dimension % 3 === axis ? 2 ** -Math.floor(dimension / 3) : 0);
  return [row(0), row(1), row(2)];
}

// A higher-dimensional embedding can project onto a plane, even one tilted away from XY.
function spansVolume(points: readonly Vec3[]): boolean {
  const tolerance = 1e-8;
  let axis: Vec3 | undefined, normal: Vec3 | undefined;
  for (const at of points) {
    const offset = sub(at, points[0]);
    if (!axis) {
      if (length(offset) > tolerance) axis = unit(offset);
    } else if (!normal) {
      const perpendicular = cross(axis, offset);
      if (length(perpendicular) > tolerance) normal = unit(perpendicular);
    } else if (Math.abs(dot(normal, offset)) > tolerance) return true;
  }
  return false;
}

export function boardLayout(
  { vertices, edges }: BoardGraph,
  marginInSpacings: number,
  projection = defaultProjection(vertices[0].position.length),
): BoardLayout {
  const dimensions = vertices[0].position.length;
  if (!Array.isArray(projection) || projection.length !== 3) throw new Error("A board projection needs three rows.");
  for (const row of projection) {
    if (!Array.isArray(row) || row.length !== dimensions || !Array.from(row).every(Number.isFinite)) {
      throw new Error(`Every projection row needs ${dimensions} finite coefficients.`);
    }
  }
  let divisor = 0;
  for (const { position } of vertices) {
    for (const value of position) divisor = Math.max(divisor, Math.abs(value));
  }
  // The layout is fitted after projection, so uniform scaling can keep the sums finite.
  const coefficientScale = projection.reduce((max, row) =>
    row.reduce((largest, value) => Math.max(largest, Math.abs(value)), max), 0) || 1;
  const weights = projection.map(row => row.map(value => value / coefficientScale));
  const embedded = vertices.map(({ position }) => {
    const xyz: [number, number, number] = [0, 0, 0];
    for (const [axis, value] of position.entries()) {
      const normalized = value / (divisor || 1);
      for (let row = 0; row < 3; row++) xyz[row] += normalized * weights[row][axis];
    }
    return xyz;
  });
  const lower: [number, number, number] = [...embedded[0]], upper: [number, number, number] = [...embedded[0]];
  for (const xyz of embedded) {
    for (let axis = 0; axis < 3; axis++) {
      lower[axis] = Math.min(lower[axis], xyz[axis]);
      upper[axis] = Math.max(upper[axis], xyz[axis]);
    }
  }
  const center = scale(add(upper, lower), .5);
  const half = sub(upper, center);
  const extent = Math.max(...half) || 1;
  const points = embedded.map<Vec3>(([x, y, z]) =>
    [(x - center[0]) / extent, (y - center[1]) / extent, (z - center[2]) / extent]);
  const distances = edges.map(([first, second]) => length(sub(points[first], points[second])))
    .filter(distance => distance > 1e-7).sort((a, b) => a - b);
  const estimate = distances[Math.floor((distances.length - 1) / 2)] ?? 2 / Math.sqrt(points.length);
  const spacing = Math.max(.0002, Math.min(2, estimate));
  const margin = spacing * marginInSpacings;
  return {
    points, spacing,
    spatial: dimensions > 2 && spansVolume(points),
    bounds: [half[0] / extent + margin, half[1] / extent + margin, half[2] / extent + spacing * .45],
  };
}
