import type { BoardGraph } from "../../core/board.js";
import { rectangularDimensions } from "../../core/grid.js";
import { add, length, sub } from "./geometry.js";
import { boardLayout, type BoardLayout, type ProjectionMatrix } from "./layout.js";
import { lift, line, shape, text } from "./primitives.js";
import type { BoardBase, BoardInstance } from "./scene.js";

const ink = "#594932";

interface TiledBoard extends BoardBase {
  highlight(id: number, color: string): BoardInstance;
}

// Reuse the tile's exact geometry in the visible pass. The base tile still handles picking.
function tileHighlight(tiles: readonly BoardInstance[]): TiledBoard["highlight"] {
  return (id, color) => ({ ...tiles[id], color, overlay: true });
}

export function lightSquare(board: BoardGraph, id: number): boolean {
  if (board.tiling?.shape === "square") return board.tiling.shades[id] === 1;
  const [x, y] = board.vertices[id].position;
  return (x + y) % 2 !== 0;
}

export function squareSelection(board: BoardGraph, tiles: TiledBoard) {
  return (id: number) => tiles.highlight(id, lightSquare(board, id) ? "#afdc82" : "#429660");
}

export function squareTiles(board: BoardGraph, palette: readonly [string, string] = ["#b8916c", "#eedfc2"]): TiledBoard {
  const layout = boardLayout(board, .62);
  const { points, spacing: s, bounds } = layout;
  const tiles = points.map((at, id) => shape("box", lift(at, -.012 * s), s / 2, s / 2, .013 * s,
    lightSquare(board, id) ? palette[1] : palette[0], id));
  const support = shape("box", [0, 0, -.13 * s], bounds[0], bounds[1], .105 * s, "#5b4937");
  const base = [support, ...tiles, ...gridLabels(board, layout, true)];
  return { layout, base, pointName: "squares", highlight: tileHighlight(tiles) };
}

export function hexTiles(board: BoardGraph, orientation: "flat" | "point", fills?: readonly string[]): TiledBoard {
  const layout = boardLayout(board, .62);
  const { points, spacing: s } = layout;
  const mesh = orientation === "flat" ? "hexFlat" : "hexPoint";
  const tiles = points.map((at, id) =>
    shape(mesh, lift(at, -.075 * s), .568 * s, .568 * s, .075 * s, fills?.[id] ?? "#e1cca5", id));
  const base = [...tiles];
  if (fills) {
    for (const [id, at] of points.entries()) {
      base.push(text(add(at, [0, -.34 * s, .005 * s]), .13 * s, board.vertices[id].label, ink));
    }
  }
  return { layout, base, pointName: "cells", highlight: tileHighlight(tiles) };
}

export function graphEdges(board: BoardGraph, projection?: ProjectionMatrix): BoardBase {
  const layout = boardLayout(board, .72, projection);
  const { points, spacing: s } = layout, base: BoardInstance[] = [];
  for (const [a, b] of board.edges) {
    if (length(sub(points[a], points[b])) > 1e-7) base.push(line(points[a], points[b], .024 * s, ink));
  }
  base.push(...gridLabels(board, layout, false));
  return { layout, base, pointName: "vertices" };
}

export function gridLabels(board: BoardGraph, { points, spacing: s }: BoardLayout, square: boolean, offset = .5): BoardInstance[] {
  const size = rectangularDimensions(board);
  if (!size) return [];
  const [width, height] = size, labels: BoardInstance[] = [];
  const maxAxisLabels = 128;
  const fileStep = Math.max(1, Math.ceil(width / maxAxisLabels));
  const rankStep = Math.max(1, Math.ceil(height / maxAxisLabels));
  for (let x = 0; x < width; x += fileStep) {
    labels.push(text(add(points[x], [square ? .34 * s : 0, (square ? -.34 : -offset) * s, .008 * s]),
      (square ? .14 : .23) * s, board.vertices[x].label.replace(/\d+$/, ""), ink));
  }
  for (let y = 0; y < height; y += rankStep) {
    labels.push(text(add(points[y * width], [(square ? -.34 : -offset) * s, square ? .34 * s : 0, .008 * s]),
      (square ? .14 : .23) * s, String(y + 1), ink));
  }
  return labels;
}
