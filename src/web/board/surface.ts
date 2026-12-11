import { describeBoard } from "./accessibility.js";
import { BoardCamera, project } from "./camera.js";
import type { Point, Vec3 } from "./geometry.js";
import { boardGestures } from "./gestures.js";
import type { ProjectionMatrix } from "./layout.js";
import type { BoardInfo, BoardPosition, BoardPresenter, BoardView, PreparedBoard } from "./scene.js";
import { WebGLBoard } from "./webgl.js";

const directions: Record<string, Point> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };

export class BoardSurface {
  private readonly frame = document.createElement("div");
  private readonly canvas = document.createElement("canvas");
  private readonly status = document.createElement("p");
  private readonly camera = new BoardCamera();
  private readonly renderer: WebGLBoard;
  private readonly nodes: HTMLButtonElement[] = [];
  private readonly reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
  private info?: BoardInfo;
  private presenter?: BoardPresenter;
  private prepared?: PreparedBoard;
  private projectionPreference?: ProjectionMatrix;
  private view?: BoardView;
  private anchors: readonly Vec3[] = [];
  private displayed: (Point | undefined)[] = [];
  private matrix: Float32Array = new Float32Array(16);
  private roving = 0;
  private locked = false;
  private queued = false;
  private dirty = true;
  private animating = false;

  constructor(private readonly root: HTMLElement, private readonly holder: HTMLElement, private readonly select?: (vertex: number) => void) {
    this.frame.className = "board-frame";
    this.frame.setAttribute("role", "group");
    this.canvas.setAttribute("aria-hidden", "true");
    this.status.className = "board-status";
    this.status.setAttribute("role", "status");
    this.frame.append(this.canvas, this.status);
    root.append(this.frame);
    this.renderer = new WebGLBoard(this.canvas, message => {
      this.status.textContent = message ?? "";
      this.status.hidden = !message;
      this.schedule();
    });
    new ResizeObserver(() => this.fit()).observe(holder);
    if (select) {
      boardGestures(this.canvas, {
        enabled: () => Boolean(this.prepared) && !this.locked,
        drag: (dx, dy, pan) => {
          if (pan) this.camera.pan(dx, dy, this.frame.clientHeight);
          else this.camera.orbit(dx, dy);
          this.schedule();
        },
        zoom: factor => this.changeZoom(factor),
        tap: (x, y) => this.tap(x, y),
      });
      for (const event of ["focusin", "focusout"]) this.frame.addEventListener(event, () => this.invalidate());
    } else {
      this.frame.setAttribute("aria-label", "Board preview");
    }
  }

  setGame(info: BoardInfo, presenter: BoardPresenter, projection?: ProjectionMatrix): void {
    if (this.info?.board === info.board && this.presenter === presenter) {
      this.setProjection(projection);
      return;
    }
    const prepared = presenter(info, projection);
    this.info = info;
    this.presenter = presenter;
    this.prepared = prepared;
    this.projectionPreference = projection;
    this.view = undefined;
    this.animating = false;
    this.anchors = prepared.layout.points;
    this.displayed = [];
    this.camera.reset();
    this.frame.setAttribute("aria-label", `${info.title} ${this.select ? "board" : "board preview"}`);
    this.renderer.setBase(prepared.base, prepared.glyphs);
    this.renderer.setState([]);
    this.rebuildControls(info);
    this.fit();
    this.invalidate();
  }

  get pointName(): PreparedBoard["pointName"] { return this.prepared?.pointName ?? "vertices"; }

  get projection(): ProjectionMatrix | undefined { return this.prepared?.projection; }

  setProjection(projection?: ProjectionMatrix): void {
    if (!this.info || !this.presenter || !this.prepared?.projection || projection === this.projectionPreference) return;
    const prepared = this.presenter(this.info, projection);
    this.prepared = prepared;
    this.projectionPreference = projection;
    this.animating = false;
    this.renderer.setBase(prepared.base, prepared.glyphs);
    this.invalidate();
  }

  private rebuildControls(info: BoardInfo): void {
    for (const node of this.nodes) node.remove();
    this.nodes.length = 0;
    this.roving = 0;
    if (!this.select) return;
    const select = this.select;
    const fragment = document.createDocumentFragment();
    for (const [id, vertex] of info.board.vertices.entries()) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "board-vertex";
      button.dataset.vertex = String(id);
      button.dataset.label = vertex.label;
      button.setAttribute("aria-label", vertex.label);
      button.tabIndex = id === 0 ? 0 : -1;
      button.addEventListener("click", () => {
        this.setRoving(id);
        select(id);
      });
      button.addEventListener("keydown", event => this.navigate(id, event));
      fragment.append(button);
      this.nodes.push(button);
    }
    this.frame.append(fragment);
  }

  setPending(pending: boolean): void {
    this.frame.setAttribute("aria-busy", String(pending));
    this.frame.setAttribute("aria-disabled", String(pending));
  }

  update(position: BoardPosition, enabled: readonly number[], selected: readonly number[]): void {
    if (!this.info || !this.prepared) return;
    if (!this.reducedMotion.matches) this.prepared.positionChanged?.(this.view?.position, position, performance.now());
    this.view = { position, enabled, selected };
    if (this.select) describeBoard(this.info, this.nodes, this.view, this.prepared.describePiece);
    this.invalidate();
  }

  private fit(): void {
    const width = Math.min(960, this.holder.clientWidth);
    const height = Math.min(800, this.holder.clientHeight);
    if (!width || !height) return;
    this.root.style.width = `${width}px`;
    this.root.style.height = `${height}px`;
    this.schedule();
  }

  private invalidate(): void {
    this.dirty = true;
    this.schedule();
  }

  private schedule(): void {
    if (this.queued) return;
    this.queued = true;
    requestAnimationFrame(now => {
      this.queued = false;
      this.paint(now);
    });
  }

  private syncCamera(): boolean {
    const width = this.frame.clientWidth, height = this.frame.clientHeight;
    const layout = this.prepared?.layout;
    if (!width || !height || !layout) return false;
    const ratio = Math.min(2, window.devicePixelRatio || 1);
    const pixelsWide = Math.max(1, Math.round(width * ratio)), pixelsHigh = Math.max(1, Math.round(height * ratio));
    if (this.canvas.width !== pixelsWide) this.canvas.width = pixelsWide;
    if (this.canvas.height !== pixelsHigh) this.canvas.height = pixelsHigh;
    this.camera.fit(layout.bounds, layout.spacing, width / height);
    this.matrix = this.camera.matrix(width / height);
    return true;
  }

  private paint(now: number): void {
    if (!this.prepared || !this.syncCamera()) return;
    if (this.view && (this.dirty || this.animating)) {
      const active = this.nodes[this.roving];
      const focus = active === document.activeElement && active?.matches(":focus-visible") ? this.roving : undefined;
      const { instances, anchors, animating = false } = this.prepared.frame({ ...this.view, focus }, now);
      this.anchors = anchors;
      this.renderer.setState(instances);
      this.dirty = false;
      this.animating = animating;
      if (this.animating) this.schedule();
    }
    this.renderer.draw(this.matrix);
    if (!this.select) return;
    const width = this.frame.clientWidth, height = this.frame.clientHeight;
    this.displayed = this.anchors.map(at => project(at, this.matrix, width, height));
    for (const [id, node] of this.nodes.entries()) {
      const [x, y] = this.displayed[id] ?? [-10, -10];
      node.style.left = `${x}px`;
      node.style.top = `${y}px`;
    }
  }

  private tap(clientX: number, clientY: number): void {
    if (this.dirty) this.paint(performance.now());
    const rect = this.canvas.getBoundingClientRect();
    const x = Math.floor((clientX - rect.left) * this.canvas.width / rect.width);
    const y = Math.floor((clientY - rect.top) * this.canvas.height / rect.height);
    const id = this.renderer.pick(this.matrix, x, y);
    if (id === undefined || !this.nodes[id]) return;
    this.setRoving(id);
    this.nodes[id].focus({ preventScroll: true });
    this.select?.(id);
  }

  private setRoving(id: number): void {
    this.nodes[this.roving].tabIndex = -1;
    this.roving = id;
    this.nodes[id].tabIndex = 0;
  }

  private navigate(from: number, event: KeyboardEvent): void {
    const direction = directions[event.key];
    if (!direction) return;
    event.preventDefault();
    const [x, y] = this.displayed[from] ?? [this.frame.clientWidth / 2, this.frame.clientHeight / 2];
    let best = Infinity, target = from;
    for (const [id, location] of this.displayed.entries()) {
      if (!location || id === from) continue;
      const dx = location[0] - x, dy = location[1] - y;
      const forward = dx * direction[0] + dy * direction[1];
      if (forward <= 2) continue;
      const cross = Math.abs(dx * direction[1] - dy * direction[0]);
      const score = forward + cross * 4;
      if (score < best) { best = score; target = id; }
    }
    this.focus(target);
  }

  findSquare(label: string): number {
    const id = this.info?.board.vertices.findIndex(vertex => vertex.label.toLowerCase() === label.trim().toLowerCase()) ?? -1;
    if (id < 0) throw new Error("No board point with that label.");
    return id;
  }

  focus(id: number): void {
    const [x, y] = this.displayed[id] ?? [-1, -1];
    if (x < 14 || y < 14 || x > this.frame.clientWidth - 14 || y > this.frame.clientHeight - 14) {
      const at = this.anchors[id];
      if (at) this.camera.center(at);
      this.schedule();
    }
    this.setRoving(id);
    this.nodes[id].focus({ preventScroll: true });
  }

  changeZoom(factor: number): void {
    if (!this.prepared || this.locked) return;
    this.camera.zoom(factor);
    this.schedule();
  }

  reset(): void {
    this.camera.reset();
    this.schedule();
  }

  lock(): boolean { return this.locked = !this.locked; }
}
