import type { EmbeddedGraph, Vertex } from "../core/board.js";
import type { BoardDecoration } from "../core/rules.js";

export type Point = readonly [number, number];
type SpatialPoint = readonly [number, number, number];

export interface GraphLayout {
  readonly points: readonly SpatialPoint[];
  readonly span: number;
  readonly spatial: boolean;
  readonly extents: Point;
}

export interface GraphViewport {
  readonly zoom: number;
  readonly pan: Point;
  readonly flipped: boolean;
  readonly yaw: number;
  readonly pitch: number;
}

export function graphLayout(vertices: readonly Vertex[]): GraphLayout {
  const spatial = vertices.some(vertex => vertex.position.length >= 3);
  let largest = 0;
  for (const { position } of vertices) for (const value of position) largest = Math.max(largest, Math.abs(value));
  const unit = largest >= 1e100 || (largest > 0 && largest < 1e-100) ? largest : 1;
  const bounds = [[Infinity, -Infinity], [Infinity, -Infinity], [Infinity, -Infinity]];
  const expanded = vertices.map(({ position }) => {
    let [x = 0, y = 0, z = 0] = position;
    x /= unit;
    y /= unit;
    z /= unit;
    for (let axis = 3; axis < position.length; axis++) {
      const angle = axis * 2.14;
      const value = position[axis] / unit * .7;
      x += value * Math.cos(angle);
      y += value * Math.sin(angle);
      z += value * Math.cos(angle * .5);
    }
    const values = [x, y, z] as const;
    for (const [axis, value] of values.entries()) {
      const range = bounds[axis];
      range[0] = Math.min(range[0], value);
      range[1] = Math.max(range[1], value);
    }
    return values;
  });
  const centers = bounds.map(([low, high]) => (low + high) / 2);
  const points = expanded.map(([x, y, z]) => [x - centers[0], y - centers[1], z - centers[2]] as const);
  const [xExtent, yExtent] = bounds.map(([low, high]) => Math.max(0, high - low));
  const extent = spatial ? points.reduce((largest, point) => Math.max(largest, 2 * Math.hypot(...point)), 0)
    : Math.max(xExtent, yExtent);
  return { points, span: extent || 1, spatial, extents: [xExtent, yExtent] };
}

export function graphAspect({ extents: [x, y], span, spatial }: GraphLayout): number {
  return spatial ? 1 : Math.max(.6, Math.min(1.8, (x || span * .4) / (y || span * .4)));
}

export function projectGraph({ points, span, spatial, extents: [xExtent, yExtent] }: GraphLayout, camera: GraphViewport, width: number, height: number): Point[] {
  const cy = Math.cos(camera.yaw), sy = Math.sin(camera.yaw);
  const cp = Math.cos(camera.pitch), sp = Math.sin(camera.pitch);
  const xSpan = spatial ? span : xExtent || span * .4;
  const ySpan = spatial ? span : yExtent || span * .4;
  const scale = .85 * camera.zoom * Math.min(width / xSpan, height / ySpan) * (camera.flipped ? -1 : 1);
  return points.map(([x, y, z]) => {
    const horizontal = spatial ? cy * x + sy * z : x;
    const depth = spatial ? cy * z - sy * x : z;
    const vertical = spatial ? cp * y - sp * depth : y;
    return [width / 2 + horizontal * scale + camera.pan[0], height / 2 - vertical * scale + camera.pan[1]];
  });
}

export function paintGraph(
  paint: CanvasRenderingContext2D, board: EmbeddedGraph, points: readonly Point[], spacing: number,
  flipped: boolean, stars: boolean, colors: readonly string[], decoration?: BoardDecoration,
): void {
  for (const face of decoration?.faces ?? []) {
    paint.fillStyle = colors[face.color];
    paint.globalAlpha = .28;
    paint.beginPath();
    paint.moveTo(...points[face.vertices[0]]);
    for (const at of face.vertices.slice(1)) paint.lineTo(...points[at]);
    paint.closePath();
    paint.fill();
  }
  paint.globalAlpha = 1;
  paint.strokeStyle = decoration ? "#99876e" : "#725b3b";
  paint.lineWidth = Math.max(1, spacing / 40);
  paint.setLineDash(decoration ? [3, 4] : []);
  paint.beginPath();
  for (const [id, [first, second]] of board.edges.entries()) {
    if (decoration && decoration.edgeColors[id] !== null) continue;
    paint.moveTo(...points[first]);
    paint.lineTo(...points[second]);
  }
  paint.stroke();
  paint.setLineDash([]);
  if (decoration) {
    paint.lineWidth = Math.max(3, Math.min(7, spacing / 15));
    paint.lineCap = "round";
    for (const [id, [first, second]] of board.edges.entries()) {
      const color = decoration.edgeColors[id];
      if (color === null) continue;
      paint.strokeStyle = colors[color];
      paint.beginPath();
      paint.moveTo(...points[first]);
      paint.lineTo(...points[second]);
      paint.stroke();
    }
  }
  paint.fillStyle = "#654f34";
  paint.beginPath();
  for (const [x, y] of points) {
    paint.moveTo(x + 1.5, y);
    paint.arc(x, y, 1.5, 0, Math.PI * 2);
  }
  paint.fill();
  drawGridLabels(paint, board, points, spacing, flipped, stars);
}

function rectangularDimensions(graph: EmbeddedGraph): Point | undefined {
  const [originX, originY] = graph.vertices[0]?.position ?? [];
  if (graph.vertices[0]?.position.length !== 2) return undefined;
  let width = 1;
  while (graph.vertices[width]?.position[1] === originY) width++;
  const height = graph.vertices.length / width;
  if (!Number.isInteger(height) || !graph.vertices.every(({ position: [x, y] }, i) =>
    Math.abs(x - originX - i % width) < 1e-8 && Math.abs(y - originY - Math.floor(i / width)) < 1e-8)) return undefined;
  return [width, height];
}

export function drawGridLabels(
  paint: CanvasRenderingContext2D, graph: EmbeddedGraph, points: readonly Point[], spacing: number, flipped: boolean, stars: boolean,
): void {
  const dimensions = rectangularDimensions(graph);
  if (!dimensions || spacing < 11) return;
  const [width, height] = dimensions;
  paint.font = `600 ${Math.max(8, Math.min(11, spacing * .47))}px system-ui`;
  paint.textAlign = "center";
  paint.textBaseline = "middle";
  const scale = paint.getTransform().a;
  const labelX = (x: number) => Math.max(9, Math.min(paint.canvas.width / scale - 9, x));
  const labelY = (y: number) => Math.max(7, Math.min(paint.canvas.height / scale - 7, y));
  const sign = flipped ? -1 : 1;
  for (let file = 0; file < width; file++) {
    const [x, y] = points[file];
    paint.fillText(graph.vertices[file].label.replace(/\d+$/, ""), x, labelY(y + sign * spacing * .55));
  }
  for (let rank = 0; rank < height; rank++) {
    const [x, y] = points[rank * width];
    paint.fillText(String(rank + 1), labelX(x - sign * spacing * .58), y);
  }
  if (!stars || width !== height || ![9, 13, 19].includes(width)
      || graph.edges.length !== (width - 1) * height + width * (height - 1)) return;
  const inset = width === 9 ? 2 : 3;
  const center = Math.floor(width / 2);
  const edge = width - 1 - inset;
  const indices = [[inset, inset], [inset, edge], [edge, inset], [edge, edge], [center, center]];
  if (width === 19) indices.push([center, inset], [center, edge], [inset, center], [edge, center]);
  for (const [file, rank] of indices) {
    const [x, y] = points[rank * width + file];
    paint.beginPath();
    paint.arc(x, y, 2.5, 0, Math.PI * 2);
    paint.fill();
  }
}
