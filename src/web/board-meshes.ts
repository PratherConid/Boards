import { add, cross, point, sub, unit, type Vec3 } from "./board-camera.js";

interface Vertex {
  readonly at: Vec3;
  readonly normal: Vec3;
  readonly uv: readonly [number, number];
}

const vertex = (at: Vec3, normal: Vec3, u = (at[0] + 1) / 2, v = (1 - at[1]) / 2): Vertex =>
  ({ at, normal, uv: [u, v] });
const top: Vec3 = [0, 0, 1];

class Mesh {
  readonly data: number[] = [];
  triangle(a: Vertex, b: Vertex, c: Vertex): void {
    for (const { at, normal, uv } of [a, b, c]) this.data.push(...at, ...normal, ...uv);
  }
  quad(a: Vertex, b: Vertex, c: Vertex, d: Vertex): void {
    this.triangle(a, b, c);
    this.triangle(a, c, d);
  }
  finish(): Float32Array { return new Float32Array(this.data); }
}

function prism(sides: number, start: number, radius = 1, bevel = 0): Float32Array {
  const mesh = new Mesh();
  const levels = bevel ? [[-1, 1 - bevel], [-.68, 1], [.68, 1], [1, 1 - bevel]] : [[-1, 1], [1, 1]];
  for (let side = 0; side < sides; side++) {
    const a = start + 2 * Math.PI * side / sides, b = a + 2 * Math.PI / sides;
    const at = (angle: number, [z, r]: readonly number[]) => point(radius * r * Math.cos(angle), radius * r * Math.sin(angle), z);
    const up = levels.at(-1)!;
    mesh.triangle(vertex(point(0, 0, 1), top), vertex(at(a, up), top), vertex(at(b, up), top));
    const down: Vec3 = [0, 0, -1];
    mesh.triangle(vertex(point(0, 0, -1), down), vertex(at(b, levels[0]), down), vertex(at(a, levels[0]), down));
    for (let row = 1; row < levels.length; row++) {
      const corners = [at(a, levels[row - 1]), at(b, levels[row - 1]), at(b, levels[row]), at(a, levels[row])];
      const normal = unit(cross(sub(corners[1], corners[0]), sub(corners[3], corners[0])));
      mesh.quad(vertex(corners[0], normal), vertex(corners[1], normal), vertex(corners[2], normal), vertex(corners[3], normal));
    }
  }
  return mesh.finish();
}

function rounded(torus: boolean, steps: number, bands: number): Float32Array {
  const mesh = new Mesh();
  const at = (step: number, band: number): Vertex => {
    const a = step * 2 * Math.PI / steps;
    const b = torus ? band * 2 * Math.PI / bands : (band / bands - .5) * Math.PI;
    const [x, y, z] = point(Math.cos(a), Math.sin(a), Math.sin(b));
    const r = Math.cos(b);
    const normal = point(r * x, r * y, z);
    return vertex(torus ? point((.92 + r * .08) * x, (.92 + r * .08) * y, z * .08) : normal, normal);
  };
  for (let j = 0; j < bands; j++) {
    for (let i = 0; i < steps; i++) mesh.quad(at(i, j), at(i + 1, j), at(i + 1, j + 1), at(i, j + 1));
  }
  return mesh.finish();
}

function quad(): Float32Array {
  const mesh = new Mesh();
  mesh.quad(vertex([-1, -1, 0], top), vertex([1, -1, 0], top), vertex([1, 1, 0], top), vertex([-1, 1, 0], top));
  return mesh.finish();
}

// The triangle's local X and Y axes become the two sides of a decorated graph face.
function triangle(): Float32Array {
  const mesh = new Mesh();
  mesh.triangle(vertex([0, 0, 0], top), vertex([1, 0, 0], top), vertex([0, 1, 0], top));
  return mesh.finish();
}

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

export const boardMeshes = {
  box: prism(4, Math.PI / 4, Math.SQRT2),
  hexFlat: prism(6, 0),
  hexPoint: prism(6, Math.PI / 2),
  rod: prism(8, 0),
  disc: prism(32, 0, 1, .08),
  sphere: rounded(false, 24, 16),
  pickSphere: rounded(false, 12, 6),
  ring: rounded(true, 24, 8),
  quad: quad(),
  triangle: triangle(),
};

export type MeshName = keyof typeof boardMeshes;
