import type { Vec3 } from "./geometry.js";
import { quad } from "./meshes.js";
import { lift, shape, text } from "./primitives.js";
import type { BoardBitmap, BoardInstance } from "./scene.js";

export interface PrismPiece {
  readonly body: Float32Array;
  readonly top?: BoardBitmap;
}

export function prismPiece(
  at: Vec3, id: number, spacing: number, color: string, { body, top }: PrismPiece, size = .45,
): BoardInstance[] {
  const radius = size * spacing, halfThickness = .04 * spacing;
  const center = lift(at, halfThickness + .006 * spacing);
  const layers = [shape(body, center, radius, radius, halfThickness, color, id)];
  if (top) {
    const face = lift(center, halfThickness + .002 * spacing);
    layers.push({ ...shape("quad", face, radius, radius, halfThickness, "#fff"), graphic: top, overlay: true });
  }
  return layers;
}

export function graphStone(at: Vec3, id: number, spacing: number, color: string): BoardInstance {
  const radius = .41 * spacing;
  return shape("sphere", at, radius, radius, radius, color, id);
}

export function intersectionTarget(at: Vec3, id: number, s: number): BoardInstance {
  return { ...shape("pickSphere", at, .38 * s, .38 * s, .27 * s, "#594932", id), onlyPick: true };
}

// Offset digits in the billboard plane so they share one projected anchor.
// Reuse a mesh per offset and just ten glyphs even on the largest boards.
const digitMeshes = new Map<number, Float32Array>();

function digitMesh(offset: number) {
  let mesh = digitMeshes.get(offset);
  if (!mesh) {
    mesh = quad(offset);
    digitMeshes.set(offset, mesh);
  }
  return mesh;
}

interface BillboardLabel {
  readonly digits?: string;
  readonly ink?: string;
  readonly rim?: string;
}

/** Keep the face, rim and label at the same depth. The entire disc is selectable. */
export function billboardDisc(
  at: Vec3, id: number, radius: number, color: string, { digits, ink, rim }: BillboardLabel = {},
): BoardInstance[] {
  const face = (r: number, fill: string) => ({
    ...shape("circle", at, r, r, r, fill, id), billboardDepth: radius,
  });
  const layers: BoardInstance[] = rim ? [face(radius, rim), face(.95 * radius, color)] : [face(radius, color)];
  if (digits) {
    const size = .89 * radius * Math.min(1, 2 / digits.length);
    for (let i = 0; i < digits.length; i++) {
      const mesh = digitMesh(i - (digits.length - 1) / 2);
      layers.push({ ...text(at, size, digits[i], ink ?? "#fff8e4"), mesh, billboardDepth: radius });
    }
  }
  return layers;
}

interface DiscLabel {
  readonly glyph?: string;
  readonly ink?: string;
  readonly radius?: number;
}

export function disc(
  at: Vec3, id: number, s: number, color: string, { radius = .37, glyph, ink }: DiscLabel = {},
): BoardInstance[] {
  const height = s * (glyph ? .138 : .092);
  const center = lift(at, height + .006 * s);
  const model = shape("disc", center, radius * s, radius * s, height, color, id);
  return glyph ? [model, text(lift(center, height + .004 * s), .33 * s, glyph, ink ?? "#fff8e4")] : [model];
}
