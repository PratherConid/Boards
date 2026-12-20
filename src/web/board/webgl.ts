import type { VertexId } from "../../core/board.js";
import { readPick } from "./picking.js";
import { boardArtworkAtlas, type AtlasRect } from "./artwork.js";
import { InstanceLayer, rgb, type InstanceBatch } from "./instance-layer.js";
import type { BoardGraphic, BoardInstance } from "./scene.js";
import { boardFragmentShader, boardVertexShader } from "./shaders.js";

type GL = WebGL2RenderingContext;

class BoardContext {
  private readonly program: WebGLProgram;
  private readonly camera: WebGLUniformLocation | null;
  private readonly pickMode: WebGLUniformLocation | null;
  private readonly translucent: WebGLUniformLocation | null;
  private readonly innerRadius: WebGLUniformLocation | null;
  private readonly artworkTexture: WebGLTexture;
  private readonly pickTarget: WebGLFramebuffer;
  private readonly pixel = new Uint32Array(4);
  private artwork: ReadonlyMap<BoardGraphic, AtlasRect> = new Map();
  private readonly base: InstanceLayer;
  private readonly state: InstanceLayer;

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
    this.translucent = gl.getUniformLocation(program, "uTranslucent");
    this.innerRadius = gl.getUniformLocation(program, "uInnerRadius");
    this.artworkTexture = gl.createTexture()!;
    this.pickTarget = gl.createFramebuffer()!;
    // Translate the viewport to render only the queried pixel. The integer
    // output is attachment 1, separate from the visible canvas color.
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.pickTarget);
    for (const [attachment, format] of [[gl.COLOR_ATTACHMENT1, gl.RGBA32UI], [gl.DEPTH_ATTACHMENT, gl.DEPTH_COMPONENT24]]) {
      const buffer = gl.createRenderbuffer()!;
      gl.bindRenderbuffer(gl.RENDERBUFFER, buffer);
      gl.renderbufferStorage(gl.RENDERBUFFER, format, 1, 1);
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, attachment, gl.RENDERBUFFER, buffer);
    }
    gl.drawBuffers([gl.NONE, gl.COLOR_ATTACHMENT1]);
    gl.readBuffer(gl.COLOR_ATTACHMENT1);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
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

  draw(matrix: Float32Array, width: number, height: number, backgroundColor?: string, pointer?: readonly [number, number]): void {
    const { gl } = this;
    const picking = pointer !== undefined;
    gl.bindFramebuffer(gl.FRAMEBUFFER, picking ? this.pickTarget : null);
    gl.viewport(pointer ? -pointer[0] : 0, pointer ? -pointer[1] : 0, width, height);
    gl.bindTexture(gl.TEXTURE_2D, this.artworkTexture);
    if (picking) {
      gl.disable(gl.BLEND);
      this.pixel.fill(0);
      gl.clearBufferuiv(gl.COLOR, 1, this.pixel);
      gl.clear(gl.DEPTH_BUFFER_BIT);
    } else {
      const [red, green, blue] = backgroundColor ? rgb(backgroundColor) : [.94, .925, .89];
      gl.clearColor(red, green, blue, 1);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    }
    gl.useProgram(this.program);
    gl.uniformMatrix4fv(this.camera, false, matrix);
    gl.uniform1i(this.pickMode, Number(picking));
    this.drawBatches(batch => batch.mode === "both" || (!picking && batch.mode === "visible"));
    if (!picking && (this.state.hasTranslucent || this.base.hasTranslucent)) {
      // Blend soft highlights and the edges of circles against completed solid geometry.
      // Keep the depth test so nearer pieces still occlude them.
      gl.depthMask(false);
      gl.uniform1i(this.translucent, 1);
      this.drawBatches(batch => batch.hasTranslucent);
      gl.uniform1i(this.translucent, 0);
      gl.depthMask(true);
    }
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

  pick(matrix: Float32Array, width: number, height: number, x: number, y: number): VertexId | undefined {
    const { gl } = this;
    this.draw(matrix, width, height, undefined, [x, y]);
    const sample = () => {
      gl.readPixels(0, 0, 1, 1, gl.RGBA_INTEGER, gl.UNSIGNED_INT, this.pixel);
      return readPick(this.pixel);
    };
    let id = sample();
    if (id === undefined && this.state.active.some(batch => batch.mode === "pick")) {
      // Expand empty intersection targets after trying the visible pieces and board.
      this.drawBatches(batch => batch.mode === "pick");
      id = sample();
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return id;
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
    this.context?.draw(matrix, this.canvas.width, this.canvas.height, backgroundColor);
  }

  pick(matrix: Float32Array, x: number, y: number): VertexId | undefined {
    const { width, height } = this.canvas;
    if (x < 0 || x >= width || y < 0 || y >= height) return undefined;
    return this.context?.pick(matrix, width, height, x, height - y - 1);
  }
}
