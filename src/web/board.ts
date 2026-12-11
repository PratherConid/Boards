import type { BoardDecoration } from "../core/rules.js";
import type { OpenGame } from "../games/catalog.js";
import { drawBoardCells, type DrawnPosition } from "./board-cells.js";
import { boardGestures } from "./board-gestures.js";
import { graphAspect, graphLayout, paintGraph, projectGraph, type GraphLayout, type Point } from "./board-geometry.js";

type GameInfo = OpenGame["info"];
type BoardPosition = ReturnType<OpenGame["view"]>;

export class BoardSurface {
  private readonly frame = document.createElement("div");
  private readonly canvas = document.createElement("canvas");
  private readonly nodes: HTMLButtonElement[] = [];
  private labels: { file: HTMLElement; rank: HTMLElement }[] = [];
  private graph?: GraphLayout;
  private decoration?: BoardDecoration;
  private drawn?: DrawnPosition;
  private displayed: Point[] = [];
  private graphSpacing = 40;
  private fittedSpacing = 40;
  private info?: GameInfo;
  private gridWidth = 8;
  private gridHeight = 8;
  private flipped = false;
  private zoom = 1;
  private pan: Point = [0, 0];
  private yaw = .44;
  private pitch = .35;
  private locked = false;
  private roving = 0;
  private layoutQueued = false;
  private readonly clickBlocked: () => boolean;

  constructor(private readonly root: HTMLElement, private readonly holder: HTMLElement, private readonly select?: (vertex: number) => void) {
    this.frame.className = "board-frame";
    if (select) {
      this.frame.setAttribute("role", "group");
    } else {
      this.frame.inert = true;
      this.frame.setAttribute("aria-hidden", "true");
    }
    this.canvas.setAttribute("aria-hidden", "true");
    root.append(this.frame);
    const observer = new ResizeObserver(() => window.requestAnimationFrame(() => this.fit()));
    observer.observe(holder);
    this.clickBlocked = select ? boardGestures(this.frame, {
      enabled: () => Boolean(this.graph) && !this.locked,
      drag: (dx, dy) => {
        if (this.graph?.spatial) {
          this.yaw += dx * .009;
          this.pitch = Math.max(-Math.PI / 2, Math.min(Math.PI / 2, this.pitch + dy * .009));
        } else this.pan = [this.pan[0] + dx, this.pan[1] + dy];
        this.scheduleLayout();
      },
      pinch: factor => this.changeZoom(factor),
    }) : () => false;
  }

  setGame(info: GameInfo): void {
    if (this.info?.board === info.board) return;
    this.info = info;
    if (this.select) this.frame.setAttribute("aria-label", `${info.title} board`);
    this.decoration = undefined;
    this.drawn = undefined;
    const squares = info.boardStyle === "squares";
    const hexes = info.boardStyle === "hexes";
    if (squares) {
      this.gridWidth = Math.max(...info.board.vertices.map(vertex => vertex.position[0])) + 1;
      this.gridHeight = Math.max(...info.board.vertices.map(vertex => vertex.position[1])) + 1;
    }
    this.frame.classList.toggle("graph", !squares);
    this.frame.classList.toggle("hexes", hexes);
    this.frame.classList.toggle("hex-flat", info.hexTiles?.orientation === "flat");
    this.frame.replaceChildren();
    this.nodes.length = 0;
    this.labels = [];
    this.roving = 0;
    this.flipped = false;
    this.zoom = 1;
    this.pan = [0, 0];
    if (info.boardStyle === "graph") this.frame.append(this.canvas);
    const layout = squares ? undefined : graphLayout(info.board.vertices);
    this.graph = hexes && layout
      ? { ...layout, extents: [layout.extents[0] + 1.2, layout.extents[1] + 1.2] }
      : layout;
    this.yaw = .44;
    this.pitch = .35;
    const markers = new Map<number, { label: string; color: number }[]>();
    for (const mark of info.markers ?? []) {
      for (const vertex of mark.vertices) {
        const current = markers.get(vertex) ?? [];
        current.push(mark);
        markers.set(vertex, current);
      }
    }
    const buttons = document.createDocumentFragment();
    for (const [id, vertex] of info.board.vertices.entries()) {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "board-vertex";
      button.dataset.vertex = String(id);
      button.dataset.label = vertex.label;
      button.tabIndex = id === 0 ? 0 : -1;
      button.classList.add(squares
        ? (id % this.gridWidth + Math.floor(id / this.gridWidth)) % 2 ? "light" : "dark" : "graph-node");
      if (hexes) button.classList.add("hex-tile");
      const fill = info.hexTiles?.colors?.[id];
      if (fill) button.style.setProperty("--hex-fill", fill);
      const tags = markers.get(id);
      if (tags?.length) {
        button.dataset.markers = tags.map(mark => mark.label).join(", ");
        button.style.setProperty("--marker-first", info.colors[tags[0].color]);
        button.style.setProperty("--marker-second", info.colors[(tags[1] ?? tags[0]).color]);
      }
      const piece = document.createElement("span");
      piece.className = "piece";
      piece.setAttribute("aria-hidden", "true");
      button.append(piece);
      if (squares) {
        const file = document.createElement("span");
        const rank = document.createElement("span");
        for (const [type, item] of [["file", file], ["rank", rank]] as const) {
          item.className = `coordinate ${type}`;
          item.setAttribute("aria-hidden", "true");
          button.append(item);
        }
        this.labels.push({ file, rank });
      } else if (hexes && info.hexTiles?.colors) {
        const coordinate = document.createElement("span");
        coordinate.className = "coordinate hex-label";
        coordinate.textContent = vertex.label;
        coordinate.setAttribute("aria-hidden", "true");
        button.append(coordinate);
      }
      if (this.select) {
        const select = this.select;
        button.addEventListener("click", () => {
          this.setRoving(id);
          if (!this.clickBlocked()) select(id);
        });
        button.addEventListener("keydown", event => this.navigate(id, event));
      }
      this.nodes.push(button);
      buttons.append(button);
    }
    this.frame.append(buttons);
    this.fit(true);
  }

  setPending(pending: boolean): void {
    this.frame.setAttribute("aria-busy", String(pending));
    this.frame.setAttribute("aria-disabled", String(pending));
  }

  private fit(force = false) {
    const aspect = this.graph ? graphAspect(this.graph) : this.gridWidth / this.gridHeight;
    const size = Math.max(80, Math.floor(Math.min(this.holder.clientWidth, this.holder.clientHeight * aspect, 720)));
    const width = `${size}px`, ratio = String(aspect);
    if (!force && this.root.style.width === width && this.root.style.aspectRatio === ratio) return;
    this.root.style.width = width;
    this.root.style.aspectRatio = ratio;
    this.layout();
  }

  update(position: BoardPosition, enabled: readonly number[], selected: readonly number[]): void {
    if (!this.info) return;
    this.drawn = drawBoardCells(this.info, this.nodes, position, enabled, selected, this.drawn);
    if (position.decoration !== this.decoration) {
      this.decoration = position.decoration;
      if (this.info.boardStyle === "graph") this.drawGraph(this.frame.clientWidth, this.frame.clientHeight);
    }
  }

  private scheduleLayout() {
    if (this.layoutQueued) return;
    this.layoutQueued = true;
    window.requestAnimationFrame(() => {
      this.layoutQueued = false;
      this.layout();
    });
  }

  private layout(): void {
    if (!this.info || this.nodes.length === 0) return;
    const width = Math.max(1, this.frame.clientWidth);
    const height = Math.max(1, this.frame.clientHeight);
    if (this.info.boardStyle === "squares") {
      this.displayed = this.nodes.map((node, id) => {
        const file = id % this.gridWidth, rank = Math.floor(id / this.gridWidth);
        const column = this.flipped ? this.gridWidth - 1 - file : file;
        const row = this.flipped ? rank : this.gridHeight - 1 - rank;
        node.style.left = `${column * 100 / this.gridWidth}%`;
        node.style.top = `${row * 100 / this.gridHeight}%`;
        node.style.width = `${100 / this.gridWidth}%`;
        node.style.height = `${100 / this.gridHeight}%`;
        node.style.fontSize = `${.79 * Math.min(width / this.gridWidth, height / this.gridHeight)}px`;
        const coordinate = this.labels[id];
        coordinate.file.textContent = row === this.gridHeight - 1 && width >= 250 ? node.dataset.label!.replace(/\d+$/, "").toLowerCase() : "";
        coordinate.rank.textContent = column === 0 ? String(rank + 1) : "";
        return [(column + .5) * width / this.gridWidth, (row + .5) * height / this.gridHeight];
      });
      return;
    }
    if (!this.graph) return;
    this.displayed = projectGraph(this.graph, {
      flipped: this.flipped, zoom: this.zoom, pan: this.pan, yaw: this.yaw, pitch: this.pitch,
    }, width, height);
    let shortest = Infinity;
    for (const [a, b] of this.info.board.edges) {
      const distance = Math.hypot(this.displayed[a][0] - this.displayed[b][0], this.displayed[a][1] - this.displayed[b][1]);
      if (distance > 1e-5) shortest = Math.min(shortest, distance);
    }
    const estimate = Number.isFinite(shortest) ? shortest : width * this.zoom / Math.sqrt(this.nodes.length);
    this.fittedSpacing = estimate / this.zoom;
    const hexes = this.info.boardStyle === "hexes";
    const flat = this.info.hexTiles?.orientation === "flat";
    this.graphSpacing = hexes ? estimate : Math.max(10, Math.min(58, estimate * .87));
    for (const [id, node] of this.nodes.entries()) {
      node.style.left = `${this.displayed[id][0]}px`;
      node.style.top = `${this.displayed[id][1]}px`;
      node.style.width = `${hexes && flat ? this.graphSpacing * 2 / Math.sqrt(3) : this.graphSpacing}px`;
      node.style.height = `${hexes && !flat ? this.graphSpacing * 2 / Math.sqrt(3) : this.graphSpacing}px`;
      if (hexes) node.style.fontSize = `${this.graphSpacing * .78}px`;
    }
    if (!hexes) this.drawGraph(width, height);
  }

  private drawGraph(width: number, height: number) {
    const ratio = window.devicePixelRatio || 1;
    this.canvas.width = Math.round(width * ratio);
    this.canvas.height = Math.round(height * ratio);
    const context = this.canvas.getContext("2d");
    if (!context || !this.info) return;
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    paintGraph(context, this.info.board, this.displayed, this.graphSpacing, this.flipped,
      this.info.id === "go", this.info.colors, this.decoration);
  }

  private setRoving(id: number) {
    this.nodes[this.roving].tabIndex = -1;
    this.roving = id;
    this.nodes[id].tabIndex = 0;
  }

  private navigate(from: number, event: KeyboardEvent) {
    const directions: Record<string, Point> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
    const direction = directions[event.key];
    if (!direction) return;
    event.preventDefault();
    const [x, y] = this.displayed[from];
    let best = Infinity, target = from;
    for (const [id, [nextX, nextY]] of this.displayed.entries()) {
      const dx = nextX - x, dy = nextY - y;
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
    if (id < 0) throw new Error("No square with that label.");
    return id;
  }

  focus(id: number): void {
    if (this.graph) {
      const [x, y] = this.displayed[id];
      const { clientWidth: width, clientHeight: height } = this.frame;
      const margin = Math.min(this.graphSpacing / 2, 18);
      if (x < margin || y < margin || x > width - margin || y > height - margin) {
        this.pan = [this.pan[0] + width / 2 - x, this.pan[1] + height / 2 - y];
        this.layout();
      }
    }
    this.setRoving(id);
    this.nodes[id].focus({ preventScroll: true });
  }

  changeZoom(factor: number): void {
    if (this.locked || !this.graph) return;
    const maximum = this.graph.spatial ? 3.5 : Math.max(3.5, Math.min(24, 28 / this.fittedSpacing));
    this.zoom = Math.max(.6, Math.min(maximum, this.zoom * factor));
    this.scheduleLayout();
  }

  flip(): void { this.flipped = !this.flipped; this.layout(); }
  reset(): void {
    this.pan = [0, 0];
    this.zoom = 1;
    this.yaw = .44;
    this.pitch = .35;
    this.flipped = false;
    this.layout();
  }
  lock(): boolean { return this.locked = !this.locked; }
}
