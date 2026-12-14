import { boardArtworkAtlas, type AtlasRect } from "./artwork.js";
import { InstanceLayer, rgb, type InstanceBatch } from "./instance-layer.js";
import type { BoardGraphic, BoardInstance } from "./scene.js";
import { boardFragmentShader, boardVertexShader } from "./shaders.js";

type GL = WebGL2RenderingContext;

class BoardContext {
  private readonly program: WebGLProgram;
  private readonly camera: WebGLUniformLocation | null;
  private readonly pickMode: WebGLUniformLocation | null;
  private readonly innerRadius: WebGLUniformLocation | null;
  private readonly artworkTexture: WebGLTexture;
  private readonly pickTarget: WebGLFramebuffer;
  private readonly pickColor: WebGLTexture;
  private readonly pickDepth: WebGLRenderbuffer;
  private readonly pixel = new Uint8Array(4);
  private artwork: ReadonlyMap<BoardGraphic, AtlasRect> = new Map();
  private readonly base: InstanceLayer;
  private readonly state: InstanceLayer;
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
    const meshes = new WeakMap<Float32Array, WebGLBuffer>();
    this.base = new InstanceLayer(gl, meshes, gl.STATIC_DRAW);
    this.state = new InstanceLayer(gl, meshes, gl.DYNAMIC_DRAW);
    this.program = program;
    this.camera = gl.getUniformLocation(program, "uCamera");
    this.pickMode = gl.getUniformLocation(program, "uPick");
    this.innerRadius = gl.getUniformLocation(program, "uInnerRadius");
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
    // A new prepared board can replace custom meshes and its artwork atlas.
    this.base.clear();
    this.state.clear();
    this.base.update(instances, this.artwork);
  }

  setState(instances: readonly BoardInstance[]): void {
    this.state.update(instances, this.artwork);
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
    this.drawBatches(batch => batch.mode === "both" || (!picking && batch.mode === "visible"));
  }

  private drawBatches(include: (batch: InstanceBatch) => boolean): void {
    const { gl } = this;
    for (const layer of [this.base, this.state]) {
      for (const batch of layer.active) {
        if (!include(batch)) continue;
        gl.uniform1f(this.innerRadius, batch.innerRadius);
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
    if (!id && this.state.active.some(batch => batch.mode === "pick")) {
      // Expand empty intersection targets after trying the visible pieces and board.
      this.drawBatches(batch => batch.mode === "pick");
      id = sample();
    }
    gl.disable(gl.SCISSOR_TEST);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return id ? id - 1 : undefined;
  }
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
