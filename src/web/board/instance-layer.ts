import type { AtlasRect } from "./artwork.js";
import { boardMeshes, type BoardMesh } from "./meshes.js";
import { writePick } from "./picking.js";
import type { BoardGraphic, BoardInstance } from "./scene.js";

type GL = WebGL2RenderingContext;
type DrawMode = "pick" | "visible" | "both" | "translucent";
type Artwork = ReadonlyMap<BoardGraphic, AtlasRect>;
const attributes = [3, 3, 3, 3, 3, 3, 4, 1] as const;
const stride = 23;
const noGraphic = [0, 0, 0, 0];

export function rgb(value: string): readonly number[] {
  const hex = value?.match(/^#([\da-f]{3}|[\da-f]{6})$/i)?.[1] ?? "555555";
  const digits = hex.length === 3 ? [...hex].map(c => c + c).join("") : hex;
  return [0, 2, 4].map(start => parseInt(digits.slice(start, start + 2), 16) / 255);
}

export class InstanceBatch {
  readonly input: WebGLVertexArrayObject;
  readonly vertices: number;
  readonly pending: BoardInstance[] = [];
  count = 0;
  private readonly buffer: WebGLBuffer;
  private data = new Float32Array(0);

  get hasTranslucent(): boolean {
    return this.mode === "translucent" || (this.mode !== "pick" && this.innerRadius >= 0);
  }

  constructor(
    private readonly gl: GL, geometry: Float32Array, vertices: WebGLBuffer,
    readonly mode: DrawMode, readonly innerRadius: number,
  ) {
    this.input = gl.createVertexArray()!;
    this.buffer = gl.createBuffer()!;
    this.vertices = geometry.length / 8;
    gl.bindVertexArray(this.input);
    gl.bindBuffer(gl.ARRAY_BUFFER, vertices);
    for (const [attribute, size, offset] of [[0, 3, 0], [1, 3, 3], [2, 2, 6]]) {
      gl.enableVertexAttribArray(attribute);
      gl.vertexAttribPointer(attribute, size, gl.FLOAT, false, 32, offset * 4);
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer);
    let offset = 0;
    for (const [index, size] of attributes.entries()) {
      const attribute = index + 3;
      gl.enableVertexAttribArray(attribute);
      if (attribute === 8) gl.vertexAttribIPointer(attribute, size, gl.UNSIGNED_INT, stride * 4, offset * 4);
      else gl.vertexAttribPointer(attribute, size, gl.FLOAT, false, stride * 4, offset * 4);
      gl.vertexAttribDivisor(attribute, 1);
      offset += size;
    }
    gl.bindVertexArray(null);
  }

  upload(artwork: Artwork, usage: number): void {
    const { gl, pending } = this;
    this.count = pending.length;
    const length = this.count * stride;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer);
    if (length > this.data.length) {
      this.data = new Float32Array(Math.max(length, this.data.length * 2));
      gl.bufferData(gl.ARRAY_BUFFER, this.data.byteLength, usage);
    }
    const data = this.data;
    const words = new Uint32Array(data.buffer);
    for (let i = 0; i < this.count; i++) {
      const instance = pending[i], from = i * stride;
      data.set(instance.at, from);
      data.set(instance.axes[0], from + 3);
      data.set(instance.axes[1], from + 6);
      data.set(instance.axes[2], from + 9);
      data.set(rgb(instance.color), from + 12);
      writePick(words, from + 15, instance.vertex);
      // Every slot is reused. Clear optional attributes left by the previous occupant.
      const graphic = instance.graphic === undefined ? undefined : artwork.get(instance.graphic);
      data.set(graphic ?? noGraphic, from + 18);
      data[from + 22] = instance.billboardDepth ?? -1;
    }
    pending.length = 0;
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, data, 0, length);
  }

  dispose(): void {
    this.gl.deleteVertexArray(this.input);
    this.gl.deleteBuffer(this.buffer);
  }
}

/** Cache resources by mesh and visibility, but draw in this frame's first-use order. */
export class InstanceLayer {
  readonly active: InstanceBatch[] = [];
  private readonly batches = new Map<BoardMesh, Map<DrawMode, InstanceBatch>>();

  get hasTranslucent(): boolean {
    return this.active.some(batch => batch.hasTranslucent);
  }

  constructor(
    private readonly gl: GL,
    private readonly meshes: WeakMap<Float32Array, WebGLBuffer>,
    private readonly usage: number,
  ) {}

  update(instances: readonly BoardInstance[], artwork: Artwork): void {
    this.active.length = 0;
    for (const instance of instances) {
      const { mesh } = instance;
      const mode = instance.onlyPick ? "pick" : instance.overlay === "translucent" ? "translucent"
        : instance.overlay ? "visible" : "both";
      let modes = this.batches.get(mesh);
      if (!modes) {
        modes = new Map();
        this.batches.set(mesh, modes);
      }
      let batch = modes.get(mode);
      if (!batch) {
        batch = this.createBatch(mesh, mode);
        modes.set(mode, batch);
      }
      if (!batch.pending.length) this.active.push(batch);
      batch.pending.push(instance);
    }
    for (const batch of this.active) batch.upload(artwork, this.usage);
  }

  private createBatch(mesh: BoardMesh, mode: DrawMode): InstanceBatch {
    const { gl } = this;
    const geometry = typeof mesh === "string" ? boardMeshes[mesh] : mesh;
    let vertices = this.meshes.get(geometry);
    if (!vertices) {
      vertices = gl.createBuffer()!;
      this.meshes.set(geometry, vertices);
      gl.bindBuffer(gl.ARRAY_BUFFER, vertices);
      gl.bufferData(gl.ARRAY_BUFFER, geometry, gl.STATIC_DRAW);
    }
    // A negative radius disables circular clipping. Rings keep the outer 16% of the radius.
    const innerRadius = mesh === "ring" ? .84 : mesh === "circle" ? 0 : -1;
    return new InstanceBatch(gl, geometry, vertices, mode, innerRadius);
  }

  clear(): void {
    for (const modes of this.batches.values()) {
      for (const batch of modes.values()) batch.dispose();
    }
    this.batches.clear();
    this.active.length = 0;
  }
}
