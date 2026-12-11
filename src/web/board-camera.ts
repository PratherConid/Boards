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

const lens = Math.tan(Math.PI / 8);
const orbitRadiansPerPixel = Math.PI / 600;
const origin: Vec3 = [0, 0, 0];

interface Quaternion {
  readonly w: number;
  readonly vector: Vec3;
}

const identity: Quaternion = { w: 1, vector: origin };

function rotate({ w, vector }: Quaternion, direction: Vec3): Vec3 {
  const twiceCross = scale(cross(vector, direction), 2);
  return add(direction, add(scale(twiceCross, w), cross(vector, twiceCross)));
}

export class BoardCamera {
  private orientation = identity;
  private magnification = 1;
  private target = origin;
  private distance = 1;
  private closest = .1;

  fit(bounds: Vec3, spacing: number, aspect: number): void {
    const [halfWidth, halfHeight, halfDepth] = bounds;
    const framedExtent = Math.max(halfWidth / aspect, halfHeight);
    this.distance = Math.max(.15, halfDepth + 1.08 * framedExtent / lens);
    this.closest = Math.min(this.distance, spacing * 1.4);
  }

  reset(): void {
    this.orientation = identity;
    this.magnification = 1;
    this.target = origin;
  }

  orbit(dx: number, dy: number): void {
    const pixels = Math.hypot(dx, dy);
    if (!pixels) return;
    const halfAngle = pixels * orbitRadiansPerPixel / 2;
    const dragW = Math.cos(halfAngle);
    const drag = scale([-dy, -dx, 0], Math.sin(halfAngle) / pixels);
    const current = this.orientation;
    // Goes applies one rotation around the camera's current right and up axes.
    // Right multiplication composes that rotation in camera-local coordinates.
    const w = current.w * dragW - dot(current.vector, drag);
    const vector = add(add(scale(drag, current.w), scale(current.vector, dragW)), cross(current.vector, drag));
    const magnitude = Math.hypot(w, ...vector);
    this.orientation = { w: w / magnitude, vector: scale(vector, 1 / magnitude) };
  }

  pan(dx: number, dy: number, height: number): void {
    const { right, up } = this.axes();
    const unitsPerPixel = 2 * lens * this.eyeDistance / height;
    this.target = add(this.target, add(scale(right, -dx * unitsPerPixel), scale(up, dy * unitsPerPixel)));
  }

  center(at: Vec3): void { this.target = at; }

  zoom(factor: number): void {
    this.magnification = Math.max(.45, Math.min(32, this.distance / this.closest, this.magnification * factor));
  }

  private get eyeDistance(): number { return Math.max(this.closest, this.distance / this.magnification); }

  matrix(aspect: number): Float32Array {
    const { right, up, back } = this.axes();
    const eye = add(this.target, scale(back, this.eyeDistance));
    const near = .004, far = Math.max(32, this.distance * 6 + length(this.target));
    const depthScale = (far + near) / (near - far);
    const depthShift = 2 * far * near / (near - far);
    const viewX = -dot(right, eye), viewY = -dot(up, eye), viewZ = -dot(back, eye);
    const horizontal = 1 / (lens * aspect), vertical = 1 / lens;
    return new Float32Array([
      right[0] * horizontal, up[0] * vertical, back[0] * depthScale, -back[0],
      right[1] * horizontal, up[1] * vertical, back[1] * depthScale, -back[1],
      right[2] * horizontal, up[2] * vertical, back[2] * depthScale, -back[2],
      viewX * horizontal, viewY * vertical, viewZ * depthScale + depthShift, -viewZ,
    ]);
  }

  private axes() {
    return {
      right: rotate(this.orientation, [1, 0, 0]),
      up: rotate(this.orientation, [0, 1, 0]),
      back: rotate(this.orientation, [0, 0, 1]),
    };
  }
}

export function project(at: Vec3, matrix: Float32Array, width: number, height: number): Point | undefined {
  const [x, y, z] = at;
  const w = x * matrix[3] + y * matrix[7] + z * matrix[11] + matrix[15];
  if (w <= 0) return undefined;
  const clipX = x * matrix[0] + y * matrix[4] + z * matrix[8] + matrix[12];
  const clipY = x * matrix[1] + y * matrix[5] + z * matrix[9] + matrix[13];
  return [(1 + clipX / w) * width / 2, (1 - clipY / w) * height / 2];
}
