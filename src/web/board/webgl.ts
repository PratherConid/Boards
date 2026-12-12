import { boardArtworkAtlas, type AtlasRect } from "./artwork.js";
import { boardMeshes, type BoardMesh } from "./meshes.js";
import type { BoardGraphic, BoardInstance } from "./scene.js";
import { boardFragmentShader, boardVertexShader } from "./shaders.js";

interface Batch {
  readonly input: WebGLVertexArrayObject;
  readonly buffer: WebGLBuffer;
  readonly vertices: number;
  readonly count: number;
  readonly visible: boolean;
  readonly pick: boolean;
  readonly circle: boolean;
}

type GL = WebGL2RenderingContext;
type DrawMode = "pick" | "visible" | "both";
const instanceAttributes = [3, 3, 3, 3, 3, 1, 4, 2, 3] as const;
const instanceStride = 25;

class BoardContext {
  private readonly program: WebGLProgram;
  private readonly camera: WebGLUniformLocation | null;
  private readonly pickMode: WebGLUniformLocation | null;
  private readonly circle: WebGLUniformLocation | null;
  private readonly meshBuffers = new WeakMap<Float32Array, WebGLBuffer>();
  private readonly artworkTexture: WebGLTexture;
  private readonly pickTarget: WebGLFramebuffer;
  private readonly pickColor: WebGLTexture;
  private readonly pickDepth: WebGLRenderbuffer;
  private readonly pixel = new Uint8Array(4);
  private artwork: ReadonlyMap<BoardGraphic, AtlasRect> = new Map();
  private base: Batch[] = [];
  private state: Batch[] = [];
  private pickSize = "";

  constructor(private readonly gl: GL) {
    const program = gl.createProgram()!;
    for (const [type, source] of [[gl.VERTEX_SHADER, boardVertexShader], [gl.FRAGMENT_SHADER, boardFragmentShader]] as const) {
      const shader = gl.createShader(type)!;
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader) ?? "Shader compilation failed");
      gl.attachShader(program, shader);
      gl.deleteShader(shader);
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program) ?? "Shader linking failed");
    this.program = program;
    this.camera = gl.getUniformLocation(program, "uCamera");
    this.pickMode = gl.getUniformLocation(program, "uPick");
    this.circle = gl.getUniformLocation(program, "uCircle");
    this.artworkTexture = gl.createTexture()!;
    this.pickTarget = gl.createFramebuffer()!;
    this.pickColor = gl.createTexture()!;
    this.pickDepth = gl.createRenderbuffer()!;
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LEQUAL);
    gl.disable(gl.DITHER);
  }

  setBase(instances: readonly BoardInstance[], graphics: readonly BoardGraphic[]): void {
    this.artwork = boardArtworkAtlas(this.gl, this.artworkTexture, instances, graphics);
    this.base = this.upload(this.base, instances);
  }

  setState(instances: readonly BoardInstance[]): void {
    this.state = this.upload(this.state, instances);
  }

  private upload(previous: Batch[], instances: readonly BoardInstance[]): Batch[] {
    const { gl } = this;
    for (const { input, buffer } of previous) {
      gl.deleteVertexArray(input);
      gl.deleteBuffer(buffer);
    }
    const groups = new Map<BoardMesh, Map<DrawMode, BoardInstance[]>>();
    const batches: BoardInstance[][] = [];
    for (const instance of instances) {
      let modes = groups.get(instance.mesh);
      if (!modes) {
        modes = new Map();
        groups.set(instance.mesh, modes);
      }
      const mode = instance.onlyPick ? "pick" : instance.overlay ? "visible" : "both";
      const group = modes.get(mode);
      if (group) group.push(instance);
      else {
        const group = [instance];
        modes.set(mode, group);
        batches.push(group);
      }
    }
    return batches.map(group => this.batch(group));
  }

  private batch(instances: readonly BoardInstance[]): Batch {
    const { gl } = this, { mesh, onlyPick, overlay } = instances[0];
    const input = gl.createVertexArray()!, buffer = gl.createBuffer()!;
    gl.bindVertexArray(input);
    const geometry = typeof mesh === "string" ? boardMeshes[mesh] : mesh;
    let vertices = this.meshBuffers.get(geometry);
    if (!vertices) {
      vertices = gl.createBuffer()!;
      this.meshBuffers.set(geometry, vertices);
      gl.bindBuffer(gl.ARRAY_BUFFER, vertices);
      gl.bufferData(gl.ARRAY_BUFFER, geometry, gl.STATIC_DRAW);
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, vertices);
    for (const [attribute, size, offset] of [[0, 3, 0], [1, 3, 3], [2, 2, 6]]) {
      gl.enableVertexAttribArray(attribute);
      gl.vertexAttribPointer(attribute, size, gl.FLOAT, false, 32, offset * 4);
    }
    const data = new Float32Array(instances.length * instanceStride);
    for (const [index, instance] of instances.entries()) {
      const from = index * instanceStride;
      data.set(instance.at, from);
      data.set(instance.axes[0], from + 3);
      data.set(instance.axes[1], from + 6);
      data.set(instance.axes[2], from + 9);
      data.set(instance.sectors?.colors[0] ?? rgb(instance.color), from + 12);
      data[from + 15] = (instance.vertex ?? -1) + 1;
      const graphic = instance.graphic && this.artwork.get(instance.graphic);
      if (graphic) data.set(graphic, from + 16);
      data.set(instance.sectors?.fractions ?? [-1, 0], from + 20);
      if (instance.sectors) data.set(instance.sectors.colors[1], from + 22);
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
    let offset = 0;
    for (const [index, size] of instanceAttributes.entries()) {
      const attribute = index + 3;
      gl.enableVertexAttribArray(attribute);
      gl.vertexAttribPointer(attribute, size, gl.FLOAT, false, instanceStride * 4, offset * 4);
      gl.vertexAttribDivisor(attribute, 1);
      offset += size;
    }
    gl.bindVertexArray(null);
    return { input, buffer, vertices: geometry.length / 8, count: instances.length,
      visible: !onlyPick, pick: !overlay, circle: mesh === "circle" };
  }

  draw(matrix: Float32Array, width: number, height: number, picking = false, backgroundColor?: string): void {
    const { gl } = this;
    gl.bindFramebuffer(gl.FRAMEBUFFER, picking ? this.pickTarget : null);
    gl.viewport(0, 0, width, height);
    gl.bindTexture(gl.TEXTURE_2D, this.artworkTexture);
    if (picking) {
      gl.clearColor(0, 0, 0, 0);
      gl.disable(gl.BLEND);
    } else {
      const [red, green, blue] = backgroundColor ? rgb(backgroundColor) : [.94, .925, .89];
      gl.clearColor(red, green, blue, 1);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    }
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.useProgram(this.program);
    gl.uniformMatrix4fv(this.camera, false, matrix);
    gl.uniform1i(this.pickMode, Number(picking));
    this.drawBatches(batch => batch.visible && (!picking || batch.pick));
  }

  private drawBatches(include: (batch: Batch) => boolean): void {
    const { gl } = this;
    for (const layer of [this.base, this.state]) {
      for (const batch of layer) {
        if (!include(batch)) continue;
        gl.uniform1i(this.circle, Number(batch.circle));
        gl.bindVertexArray(batch.input);
        gl.drawArraysInstanced(gl.TRIANGLES, 0, batch.vertices, batch.count);
      }
    }
    gl.bindVertexArray(null);
  }

  pick(matrix: Float32Array, width: number, height: number, x: number, y: number): number | undefined {
    const { gl } = this, size = `${width}x${height}`;
    if (size !== this.pickSize) {
      gl.bindTexture(gl.TEXTURE_2D, this.pickColor);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.bindRenderbuffer(gl.RENDERBUFFER, this.pickDepth);
      gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT24, width, height);
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.pickTarget);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.pickColor, 0);
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, this.pickDepth);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      this.pickSize = size;
    }
    // Sample the same nearest surface as the displayed scene, at the pointer pixel.
    gl.enable(gl.SCISSOR_TEST);
    gl.scissor(x, y, 1, 1);
    this.draw(matrix, width, height, true);
    const sample = () => {
      gl.readPixels(x, y, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, this.pixel);
      return this.pixel[0] | this.pixel[1] << 8 | this.pixel[2] << 16;
    };
    let id = sample();
    if (!id && this.state.some(batch => !batch.visible)) {
      // Expand empty intersection targets after trying the visible pieces and board.
      this.drawBatches(batch => !batch.visible);
      id = sample();
    }
    gl.disable(gl.SCISSOR_TEST);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return id ? id - 1 : undefined;
  }
}

function rgb(value: string): readonly number[] {
  const hex = value?.match(/^#([\da-f]{3}|[\da-f]{6})$/i)?.[1] ?? "555555";
  const digits = hex.length === 3 ? [...hex].map(c => c + c).join("") : hex;
  return [0, 2, 4].map(start => parseInt(digits.slice(start, start + 2), 16) / 255);
}

export class WebGLBoard {
  private context?: BoardContext;
  private base: readonly BoardInstance[] = [];
  private state: readonly BoardInstance[] = [];
  private graphics: readonly BoardGraphic[] = [];

  constructor(private readonly canvas: HTMLCanvasElement, report: (message?: string) => void) {
    const create = () => {
      try {
        const gl = canvas.getContext("webgl2", { alpha: false, antialias: true });
        if (!gl) { report("This browser needs WebGL 2 to display the board."); return; }
        this.context = new BoardContext(gl);
        this.context.setBase(this.base, this.graphics);
        this.context.setState(this.state);
        report();
      } catch (error) {
        this.context = undefined;
        console.error("Board renderer initialization failed", error);
        report("The board renderer could not start.");
      }
    };
    canvas.addEventListener("webglcontextlost", event => {
      event.preventDefault();
      this.context = undefined;
      report("Restoring the board view…");
    });
    canvas.addEventListener("webglcontextrestored", create);
    create();
  }

  setBase(instances: readonly BoardInstance[], graphics: readonly BoardGraphic[] = []): void {
    this.base = instances;
    this.graphics = graphics;
    this.context?.setBase(instances, graphics);
  }

  setState(instances: readonly BoardInstance[]): void {
    this.state = instances;
    this.context?.setState(instances);
  }

  draw(matrix: Float32Array, backgroundColor?: string): void {
    this.context?.draw(matrix, this.canvas.width, this.canvas.height, false, backgroundColor);
  }

  pick(matrix: Float32Array, x: number, y: number): number | undefined {
    const { width, height } = this.canvas;
    if (x < 0 || x >= width || y < 0 || y >= height) return undefined;
    return this.context?.pick(matrix, width, height, x, height - y - 1);
  }
}
