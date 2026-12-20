import { controlTransform, describeBoard, positionControls } from "./accessibility.js";
import { BoardViewport, project } from "./camera.js";
import type { Point, Vec3 } from "./geometry.js";
import { boardGestures } from "./gestures.js";
import type { ProjectionMatrix } from "./layout.js";
import type { BoardFrameInput, BoardInfo, BoardPresenter, PreparedBoard } from "./scene.js";
import { WebGLBoard } from "./webgl.js";

const directions: Record<string, Point> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };

export class BoardSurface {
  private readonly frame = document.createElement("div");
  private readonly canvas = document.createElement("canvas");
  private readonly status = document.createElement("p");
  private viewport = new BoardViewport();
  private get camera() { return this.viewport.camera; }
  private readonly renderer: WebGLBoard;
  private readonly controls = document.createElement("div");
  private readonly nodes: HTMLButtonElement[] = [];
  private readonly reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
  private info?: BoardInfo;
  private presenter?: BoardPresenter;
  private prepared?: PreparedBoard;
  private appliedProjection?: ProjectionMatrix;
  private view?: BoardFrameInput;
  private anchors: readonly Vec3[] = [];
  private matrix: Float32Array = new Float32Array(16);
  private pointerFocus = false;
  private cancelGesture?: () => void;
  private queued = false;
  private dirty = true;
  private animating = false;

  constructor(root: HTMLElement, private readonly select?: (vertex: number) => void) {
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
    new ResizeObserver(() => this.schedule()).observe(this.frame);
    if (select) {
      this.controls.className = "board-vertices";
      this.frame.append(this.controls);
      // Keep focus on the vertex during camera gestures. A completed tap moves it in tap().
      this.canvas.addEventListener("pointerdown", event => {
        if (event.button === 0 && document.activeElement === this.nodes[this.viewport.cursor]) event.preventDefault();
      });
      this.cancelGesture = boardGestures(this.canvas, {
        enabled: () => Boolean(this.prepared) && !this.viewport.locked,
        drag: (dx, dy, pan) => {
          if (pan) this.camera.pan(dx, dy, this.frame.clientHeight);
          else this.camera.orbit(dx, dy);
          this.schedule();
        },
        zoom: factor => this.changeZoom(factor),
        tap: (x, y) => this.tap(x, y),
      });
      for (const event of ["focusin", "focusout", "keydown"]) {
        this.frame.addEventListener(event, () => {
          this.pointerFocus = false;
          this.invalidate();
        });
      }
    } else {
      this.frame.setAttribute("aria-label", "Board preview");
    }
  }

  setGame(info: BoardInfo, presenter: BoardPresenter, viewport?: BoardViewport): void {
    const current = this.info;
    const projection = viewport?.projection;
    const sameBoard = (!viewport || viewport === this.viewport) && current?.board === info.board && current.title === info.title && current.seats === info.seats
      && current.colors === info.colors && current.markers === info.markers && this.presenter === presenter;
    if (sameBoard && this.appliedProjection === projection) return;
    if (projection !== undefined && !presenter.editableProjection?.(info.board)) throw new Error("This board does not offer an editable projection.");
    const prepared = presenter.prepare(info, projection);
    this.cancelGesture?.();
    this.info = info;
    this.presenter = presenter;
    this.prepared = prepared;
    this.appliedProjection = projection;
    this.animating = false;
    this.frame.style.backgroundColor = prepared.backgroundColor ?? "";
    this.renderer.setBase(prepared.base, prepared.graphics);
    if (!sameBoard) {
      this.view = undefined;
      this.anchors = [];
      this.viewport = viewport ?? new BoardViewport();
      this.frame.setAttribute("aria-label", `${info.title} ${this.select ? "board" : "board preview"}`);
      this.renderer.setState([]);
      this.rebuildControls(info);
    }
    this.invalidate();
  }

  get pointName(): PreparedBoard["pointName"] { return this.prepared?.pointName ?? "vertices"; }

  private rebuildControls(info: BoardInfo): void {
    this.nodes.length = 0;
    if (!this.select) return;
    if (this.viewport.cursor >= info.board.vertices.length) this.viewport.cursor = 0;
    const select = this.select;
    const fragment = document.createDocumentFragment();
    for (const [id, vertex] of info.board.vertices.entries()) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "board-vertex";
      button.dataset.vertex = String(id);
      button.dataset.label = vertex.label;
      button.setAttribute("aria-label", vertex.label);
      button.tabIndex = id === this.viewport.cursor ? 0 : -1;
      button.addEventListener("click", () => {
        this.setRoving(id);
        select(id);
      });
      button.addEventListener("keydown", event => this.navigate(id, event));
      fragment.append(button);
      this.nodes.push(button);
    }
    this.controls.replaceChildren(fragment);
  }

  setPending(pending: boolean): void {
    if (pending) this.cancelGesture?.();
    this.frame.setAttribute("aria-busy", String(pending));
    this.frame.setAttribute("aria-disabled", String(pending));
  }

  update(position: BoardFrameInput["position"], enabled: readonly number[], selected: readonly number[],
    control?: BoardFrameInput["control"]): void {
    if (!this.info || !this.prepared) return;
    // A pointer pressed on one position cannot select a move on another.
    if (this.view?.position !== position) this.cancelGesture?.();
    if (!this.reducedMotion.matches) this.prepared.positionChanged?.(this.view?.position, position, performance.now());
    this.view = { position, enabled, selected, control };
    if (this.select) describeBoard(this.info, this.nodes, this.view, this.prepared.describePiece);
    this.invalidate();
  }

  invalidate(): void {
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
    if (this.select) this.controls.style.transform = controlTransform(this.matrix, width, height);
    return true;
  }

  private paint(now: number): void {
    if (!this.prepared || !this.syncCamera()) return;
    if (this.view && (this.dirty || this.animating)) {
      const active = this.nodes[this.viewport.cursor];
      const focus = !this.pointerFocus && active === document.activeElement && active?.matches(":focus-visible")
        ? this.viewport.cursor : undefined;
      const { instances, anchors, animating = false } = this.prepared.frame({ ...this.view, focus, display: this.viewport.display }, now);
      if (this.select) positionControls(this.nodes, this.anchors, anchors);
      this.anchors = anchors;
      this.renderer.setState(instances);
      this.dirty = false;
      this.animating = animating;
      if (this.animating) this.schedule();
    }
    this.renderer.draw(this.matrix, this.prepared.backgroundColor);
  }

  private tap(clientX: number, clientY: number): void {
    if (this.dirty) this.paint(performance.now());
    const rect = this.canvas.getBoundingClientRect();
    const x = Math.floor((clientX - rect.left) * this.canvas.width / rect.width);
    const y = Math.floor((clientY - rect.top) * this.canvas.height / rect.height);
    const id = this.renderer.pick(this.matrix, x, y);
    if (typeof id !== "number" || !this.nodes[id]) return;
    this.setRoving(id);
    // Keep arrow navigation anchored here. A programmatic focus can match :focus-visible even on a tap.
    this.nodes[id].focus({ preventScroll: true });
    this.pointerFocus = true;
    this.invalidate();
    this.select?.(id);
  }

  private setRoving(id: number): void {
    this.nodes[this.viewport.cursor].tabIndex = -1;
    this.viewport.cursor = id;
    this.nodes[id].tabIndex = 0;
  }

  private navigate(from: number, event: KeyboardEvent): void {
    const direction = directions[event.key];
    if (!direction) return;
    event.preventDefault();
    const width = this.frame.clientWidth, height = this.frame.clientHeight;
    if (!this.anchors[from]) return;
    const [x, y] = project(this.anchors[from], this.matrix, width, height) ?? [width / 2, height / 2];
    let best = Infinity, target = from;
    for (const [id, at] of this.anchors.entries()) {
      if (id === from) continue;
      const location = project(at, this.matrix, width, height);
      if (!location) continue;
      const dx = location[0] - x, dy = location[1] - y;
      const forward = dx * direction[0] + dy * direction[1];
      if (forward <= 2) continue;
      const cross = Math.abs(dx * direction[1] - dy * direction[0]);
      const score = forward + cross * 4;
      if (score < best) { best = score; target = id; }
    }
    this.focus(target);
  }

  private focus(id: number): void {
    const width = this.frame.clientWidth, height = this.frame.clientHeight;
    const at = this.anchors[id];
    const [x, y] = project(at, this.matrix, width, height) ?? [-1, -1];
    if (x < 14 || y < 14 || x > width - 14 || y > height - 14) {
      this.camera.center(at);
      this.schedule();
    }
    this.setRoving(id);
    this.nodes[id].focus({ preventScroll: true });
  }

  changeZoom(factor: number): void {
    if (!this.prepared) return;
    this.camera.zoom(factor);
    this.schedule();
  }

  reset(): void {
    this.camera.reset();
    this.schedule();
  }

}
