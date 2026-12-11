import type { OpenGame } from "../games/catalog.js";
import type { DrawnPosition } from "./board-cells.js";
import { projectSpatial, spatialLayout, spatialOpacity, stoneDepthOffset, stoneRadius,
  type ProjectedVertex, type SpatialView } from "./spatial-camera.js";

const svgNamespace = "http://www.w3.org/2000/svg";
const gridColor = "#000";
let nextSceneId = 0;

function svg<K extends keyof SVGElementTagNameMap>(name: K, attributes: Record<string, string | number> = {}) {
  const element = document.createElementNS(svgNamespace, name);
  for (const [key, value] of Object.entries(attributes)) element.setAttribute(key, String(value));
  return element;
}

type SceneItem = { edge: number; depth: number } | { vertex: number; depth: number };

export class SpatialBoard {
  readonly element = svg("svg", { class: "spatial-board", "aria-hidden": "true" });
  private readonly gradientPrefix = `go-scene-${++nextSceneId}-`;
  private readonly layout: ReturnType<typeof spatialLayout>;
  private projected: readonly ProjectedVertex[] = [];

  constructor(private readonly info: OpenGame["info"]) {
    this.layout = spatialLayout(info.board.vertices);
  }

  project(view: SpatialView, width: number, height: number): readonly ProjectedVertex[] {
    this.element.setAttribute("viewBox", `0 0 ${width} ${height}`);
    this.projected = projectSpatial(this.layout, view, width, height);
    return this.projected;
  }

  hit(clientX: number, clientY: number, position: DrawnPosition): number | undefined {
    const bounds = this.element.getBoundingClientRect();
    const { width, height } = this.element.viewBox.baseVal;
    const x = (clientX - bounds.left) * width / bounds.width;
    const y = (clientY - bounds.top) * height / bounds.height;
    let best: number | undefined, closest = Infinity;
    for (const [id, point] of this.projected.entries()) {
      if (position.position.pieces[id] || spatialOpacity(point.depth, this.layout.dmax) < .5) continue;
      const distance = Math.hypot(x - point.center[0], y - point.center[1]);
      if (distance < closest) { best = id; closest = distance; }
    }
    if (best !== undefined && closest < this.projected[best].radius * 1.3 && position.available.has(best)) return best;
    return undefined;
  }

  draw(drawn: DrawnPosition, focused?: number): void {
    if (!this.projected.length) return;
    const points = this.projected;
    // As in Goes, each edge sorts by its farther end, behind both endpoint stones.
    const items: SceneItem[] = this.info.board.edges.map(([first, second], edge) =>
      ({ edge, depth: Math.min(points[first].depth, points[second].depth) }));
    for (const [vertex, point] of points.entries()) {
      const piece = drawn.position.pieces[vertex];
      if (piece || drawn.available.has(vertex) || drawn.draft.has(vertex) || drawn.highlighted.has(vertex) || focused === vertex) {
        items.push({ vertex, depth: point.depth + (piece ? stoneDepthOffset : 0) });
      }
    }
    items.sort((a, b) => a.depth - b.depth);
    const defs = svg("defs"), scene = svg("g");
    for (const item of items) {
      if ("edge" in item) scene.append(this.drawEdge(item.edge, defs));
      else scene.append(this.drawVertex(item.vertex, item.depth, drawn, focused));
    }
    this.element.replaceChildren(defs, scene);
  }

  private drawEdge(id: number, defs: SVGDefsElement): SVGLineElement {
    const [first, second] = this.info.board.edges[id];
    const start = this.projected[first], end = this.projected[second];
    const endpoints = { x1: start.center[0], y1: start.center[1], x2: end.center[0], y2: end.center[1] };
    const nearAlpha = spatialOpacity(start.depth, this.layout.dmax), farAlpha = spatialOpacity(end.depth, this.layout.dmax);
    const line = svg("line", { ...endpoints, stroke: gridColor, "stroke-width": 1, "data-edge": id });
    if (nearAlpha === farAlpha || (endpoints.x1 === endpoints.x2 && endpoints.y1 === endpoints.y2)) {
      line.setAttribute("opacity", String(nearAlpha));
    } else {
      const gradientId = this.gradientPrefix + id;
      const gradient = svg("linearGradient", { id: gradientId, gradientUnits: "userSpaceOnUse", ...endpoints });
      gradient.append(svg("stop", { offset: 0, "stop-color": gridColor, "stop-opacity": nearAlpha }),
        svg("stop", { offset: 1, "stop-color": gridColor, "stop-opacity": farAlpha }));
      defs.append(gradient);
      line.setAttribute("stroke", `url(#${gradientId})`);
    }
    return line;
  }

  private drawVertex(id: number, depth: number, drawn: DrawnPosition, focused?: number): SVGCircleElement {
    const { center: [cx, cy], radius } = this.projected[id];
    const piece = drawn.position.pieces[id];
    const outline = focused === id ? "#137592" : drawn.draft.has(id) ? "#125a48"
      : drawn.lastMove.has(id) ? "#c68d3e" : drawn.highlighted.has(id) ? "#a1512a" : undefined;
    return svg("circle", { cx, cy, r: piece || outline ? radius : radius * .09 / stoneRadius,
      fill: piece ? this.info.colors[piece.color] : outline ? "none" : gridColor,
      stroke: outline ?? (piece ? "#333" : "none"), "stroke-width": outline ? 2 : 1,
      opacity: spatialOpacity(depth, this.layout.dmax), "data-vertex": id,
      class: piece ? "spatial-stone" : "spatial-point" });
  }
}
