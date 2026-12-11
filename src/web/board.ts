import { describeBoard } from "./board-accessibility.js";
import { BoardCamera, project, type Point, type Vec3 } from "./board-camera.js";
import { boardGestures } from "./board-gestures.js";
import { boardLayout, type BoardLayout, type BoardPosition, type GameInfo } from "./board-layout.js";
import { boardBase, boardState, type BoardView, type DiscFlip } from "./board-scene.js";
import { WebGLBoard } from "./board-webgl.js";

const directions: Record<string, Point> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
const flipDuration = 180;

export class BoardSurface {
  private readonly frame = document.createElement("div");
  private readonly canvas = document.createElement("canvas");
  private readonly status = document.createElement("p");
  private readonly camera = new BoardCamera();
  private readonly renderer: WebGLBoard;
  private readonly nodes: HTMLButtonElement[] = [];
  private readonly reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
  private readonly flips = new Map<number, { before: number; started: number }>();
  private info?: GameInfo;
  private layout?: BoardLayout;
  private view?: BoardView;
  private anchors: readonly Vec3[] = [];
  private displayed: (Point | undefined)[] = [];
  private matrix: Float32Array = new Float32Array(16);
  private roving = 0;
  private locked = false;
  private queued = false;
  private dirty = true;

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
        enabled: () => Boolean(this.layout) && !this.locked,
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

  setGame(info: GameInfo): void {
    if (this.info?.board === info.board && this.info.id === info.id) return;
    this.info = info;
    this.layout = boardLayout(info);
    this.view = undefined;
    this.flips.clear();
    this.camera.reset();
    this.frame.setAttribute("aria-label", `${info.title} ${this.select ? "board" : "board preview"}`);
    this.renderer.setBase(boardBase(info, this.layout));
    this.rebuildControls(info);
    this.fit();
    this.invalidate();
  }

  private rebuildControls(info: GameInfo): void {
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
    if (!this.info) return;
    if (this.info.id === "othello" && !this.reducedMotion.matches && this.view?.position.ply !== position.ply) {
      for (const [id, current] of position.pieces.entries()) {
        const prior = this.view?.position.pieces[id];
        if (prior?.kind === "disc" && current?.kind === "disc" && prior.color !== current.color) {
          this.flips.set(id, { before: prior.color, started: performance.now() });
        }
      }
    }
    this.view = { position, enabled, selected };
    if (this.select) describeBoard(this.info, this.nodes, position, enabled, selected);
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
    if (!width || !height || !this.layout) return false;
    const ratio = Math.min(2, window.devicePixelRatio || 1);
    const pixelsWide = Math.max(1, Math.round(width * ratio)), pixelsHigh = Math.max(1, Math.round(height * ratio));
    if (this.canvas.width !== pixelsWide) this.canvas.width = pixelsWide;
    if (this.canvas.height !== pixelsHigh) this.canvas.height = pixelsHigh;
    this.camera.fit(this.layout.bounds, this.layout.spacing, width / height);
    this.matrix = this.camera.matrix(width / height);
    return true;
  }

  private paint(now: number): void {
    if (!this.info || !this.layout || !this.syncCamera()) return;
    if (this.dirty || this.flips.size) {
      const flips = new Map<number, DiscFlip>();
      for (const [id, flip] of this.flips) {
        const progress = Math.max(0, (now - flip.started) / flipDuration);
        if (progress >= 1) this.flips.delete(id);
        else flips.set(id, { before: flip.before, progress });
      }
      const active = this.nodes[this.roving];
      const focus = active === document.activeElement && active?.matches(":focus-visible") ? this.roving : undefined;
      const { instances, anchors } = boardState(this.info, this.layout, this.view, focus, flips);
      this.anchors = anchors;
      this.renderer.setState(instances);
      this.dirty = false;
      if (this.flips.size) this.schedule();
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
      const at = this.anchors[id] ?? this.layout?.points[id];
      if (at) this.camera.center(at);
      this.schedule();
    }
    this.setRoving(id);
    this.nodes[id].focus({ preventScroll: true });
  }

  changeZoom(factor: number): void {
    if (!this.layout || this.locked) return;
    this.camera.zoom(factor);
    this.schedule();
  }

  reset(): void {
    this.camera.reset();
    this.schedule();
  }

  lock(): boolean { return this.locked = !this.locked; }
}
