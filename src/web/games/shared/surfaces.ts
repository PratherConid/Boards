import { rectangularDimensions, type BoardGraph } from "../../../core/board.js";
import { add, length, sub } from "../../board/geometry.js";
import { boardLayout, defaultProjection, type BoardLayout, type ProjectionMatrix } from "../../board/layout.js";
import { lift, line, shape, text } from "../../board/primitives.js";
import type { BoardBase, BoardInfo, BoardInstance } from "../../board/scene.js";

const ink = "#594932";

export function squareTiles(board: BoardGraph, palette: readonly [string, string] = ["#b8916c", "#eedfc2"]): BoardBase {
  const layout = boardLayout(board, .62);
  const { points, spacing: s, bounds } = layout;
  const base = [shape("box", [0, 0, -.13 * s], bounds[0], bounds[1], .105 * s, "#5b4937")];
  for (const [id, at] of points.entries()) {
    const [x, y] = board.vertices[id].position;
    const color = (x + y) % 2 !== 0 ? palette[1] : palette[0];
    base.push(shape("box", lift(at, -.012 * s), s / 2, s / 2, .013 * s, color, id));
  }
  base.push(...gridLabels(board, layout, true));
  return { layout, base, pointName: "squares" };
}

export function hexTiles(info: BoardInfo, orientation: "flat" | "point", fills?: readonly string[]): BoardBase {
  const layout = boardLayout(info.board, .62);
  const { points, spacing: s } = layout, base: BoardInstance[] = [];
  const mesh = orientation === "flat" ? "hexFlat" : "hexPoint";
  const markers = new Map<number, number[]>();
  for (const mark of info.markers ?? []) {
    for (const id of mark.vertices) markers.set(id, [...(markers.get(id) ?? []), mark.color]);
  }
  for (const [id, at] of points.entries()) {
    base.push(shape(mesh, lift(at, -.075 * s), .568 * s, .568 * s, .075 * s, fills?.[id] ?? "#e1cca5", id));
    for (const [index, color] of (markers.get(id) ?? []).entries()) {
      const dx = index === 0 ? -.28 * s : .28 * s;
      base.push({ ...shape(mesh, add(at, [dx, 0, .011 * s]), .078 * s, .078 * s, .008 * s, info.colors[color]), overlay: true });
    }
  }
  if (fills) {
    for (const [id, at] of points.entries()) {
      base.push(text(add(at, [0, -.34 * s, .005 * s]), .13 * s, info.board.vertices[id].label, ink));
    }
  }
  return { layout, base, pointName: "cells" };
}

export function graphEdges(
  board: BoardGraph, { vertexDots = true, projection }: { vertexDots?: boolean; projection?: ProjectionMatrix } = {},
): BoardBase {
  const dimensions = board.vertices[0].position.length;
  const matrix = projection?.[0].length === dimensions ? projection : defaultProjection(dimensions);
  const layout = boardLayout(board, .72, matrix);
  const { points, spacing: s } = layout, base: BoardInstance[] = [];
  for (const [a, b] of board.edges) {
    if (length(sub(points[a], points[b])) > 1e-7) base.push(line(points[a], points[b], .024 * s, ink));
  }
  if (vertexDots) {
    const size = .06 * s;
    for (const [id, at] of points.entries()) base.push(shape("rod", at, size, size, size, ink, id));
  }
  base.push(...gridLabels(board, layout, false));
  return { layout, base, pointName: "vertices", projection: matrix };
}

function gridLabels(board: BoardGraph, { points, spacing: s }: BoardLayout, square: boolean): BoardInstance[] {
  const size = rectangularDimensions(board);
  if (!size) return [];
  const [width, height] = size, labels: BoardInstance[] = [];
  const maxAxisLabels = 128;
  const fileStep = Math.max(1, Math.ceil(width / maxAxisLabels));
  const rankStep = Math.max(1, Math.ceil(height / maxAxisLabels));
  for (let x = 0; x < width; x += fileStep) {
    labels.push(text(add(points[x], [square ? .34 * s : 0, (square ? -.34 : -.5) * s, .008 * s]),
      (square ? .14 : .23) * s, board.vertices[x].label.replace(/\d+$/, ""), ink));
  }
  for (let y = 0; y < height; y += rankStep) {
    labels.push(text(add(points[y * width], [(square ? -.34 : -.5) * s, square ? .34 * s : 0, .008 * s]),
      (square ? .14 : .23) * s, String(y + 1), ink));
  }
  return labels;
}
