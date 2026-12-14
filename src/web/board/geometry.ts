export type Point = readonly [number, number];
export type Vec3 = readonly [number, number, number];

export const point = (x: number, y: number, z: number): Vec3 => [x, y, z];
export const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
export const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const scale = (a: Vec3, factor: number): Vec3 => [a[0] * factor, a[1] * factor, a[2] * factor];
export const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a: Vec3, b: Vec3): Vec3 =>
  [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const length = (a: Vec3): number => Math.hypot(...a);
export const unit = (a: Vec3): Vec3 => scale(a, 1 / (length(a) || 1));

export function faceTriangles(corners: readonly Vec3[]): (readonly [Vec3, Vec3, Vec3])[] {
  const normal = corners.reduce<Vec3>((sum, at, index) => add(sum, cross(at, corners[(index + 1) % corners.length])), [0, 0, 0]);
  const axis = Math.abs(normal[0]) > Math.abs(normal[1]) ? 0 : 1;
  const primary = Math.abs(normal[axis]) > Math.abs(normal[2]) ? axis : 2;
  const sign = Math.sign(normal[primary]);
  const turn = (a: Vec3, b: Vec3, c: Vec3) => sign * cross(sub(b, a), sub(c, a))[primary];
  const boundary = [...corners], triangles: (readonly [Vec3, Vec3, Vec3])[] = [];
  while (boundary.length > 3) {
    const ear = boundary.findIndex((b, index) => {
      const a = boundary.at(index - 1)!, c = boundary[(index + 1) % boundary.length];
      return turn(a, b, c) > 1e-10 && !boundary.some(p => p !== a && p !== b && p !== c
        && turn(a, b, p) >= 0 && turn(b, c, p) >= 0 && turn(c, a, p) >= 0);
    });
    if (ear < 0) break;
    triangles.push([boundary.at(ear - 1)!, boundary[ear], boundary[(ear + 1) % boundary.length]]);
    boundary.splice(ear, 1);
  }
  for (let i = 1; i + 1 < boundary.length; i++) triangles.push([boundary[0], boundary[i], boundary[i + 1]]);
  return triangles;
}
