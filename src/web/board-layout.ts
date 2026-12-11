import type { OpenGame } from "../games/catalog.js";
import { add, length, scale, sub, type Vec3 } from "./board-camera.js";

export type GameInfo = OpenGame["info"];
export type BoardPosition = ReturnType<OpenGame["view"]>;

export interface BoardLayout {
  readonly points: readonly Vec3[];
  readonly spacing: number;
  readonly bounds: Vec3;
}

export function boardLayout(info: GameInfo): BoardLayout {
  const { vertices, edges } = info.board;
  let divisor = 0;
  for (const { position } of vertices) {
    for (const value of position) divisor = Math.max(divisor, Math.abs(value));
  }
  const embedded = vertices.map(({ position }) => {
    const xyz: [number, number, number] = [0, 0, 0];
    for (const [axis, value] of position.entries()) {
      xyz[axis % 3] += value / (divisor || 1) * 2 ** -Math.floor(axis / 3);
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
  const points = embedded.map(xyz => scale(sub(xyz, center), 1 / extent));
  const distances = edges.map(([first, second]) => length(sub(points[first], points[second])))
    .filter(distance => distance > 1e-7).sort((a, b) => a - b);
  const estimate = distances[Math.floor((distances.length - 1) / 2)] ?? 2 / Math.sqrt(points.length);
  const spacing = Math.max(.0002, Math.min(2, estimate));
  const margin = spacing * (info.boardStyle === "graph" ? .72 : .62);
  return {
    points, spacing,
    bounds: [half[0] / extent + margin, half[1] / extent + margin, half[2] / extent + spacing * .45],
  };
}

export function rectangularDimensions(info: GameInfo): readonly [number, number] | undefined {
  const { vertices } = info.board;
  const [originX, originY, ...remaining] = vertices[0].position;
  if (originY === undefined) return undefined;
  let width = 1;
  while (vertices[width]?.position[1] === originY) width++;
  const height = vertices.length / width;
  if (!Number.isInteger(height) || !vertices.every(({ position: [x, y, ...extra] }, id) =>
    Math.abs(x - originX - id % width) < 1e-8 && Math.abs(y - originY - Math.floor(id / width)) < 1e-8
    && extra.every((value, axis) => value === remaining[axis]))) return undefined;
  return [width, height];
}
