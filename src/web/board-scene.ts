import type { PieceView } from "../core/rules.js";
import { add, cross, length, point, scale, sub, unit, type Vec3 } from "./board-camera.js";
import { rectangularDimensions, type BoardLayout, type BoardPosition, type GameInfo } from "./board-layout.js";
import { faceTriangles, type MeshName } from "./board-meshes.js";

export interface BoardInstance {
  readonly mesh: MeshName;
  readonly at: Vec3;
  readonly axes: readonly [Vec3, Vec3, Vec3];
  readonly color: string;
  readonly vertex?: number;
  readonly onlyPick?: boolean;
  readonly overlay?: boolean;
  readonly glyph?: string;
  readonly fractions?: readonly [number, number];
}

export interface BoardView {
  readonly position: BoardPosition;
  readonly enabled: readonly number[];
  readonly selected: readonly number[];
}

export interface DiscFlip {
  readonly before: number;
  readonly progress: number;
}

const up: Vec3 = [0, 0, 1];
export const pieceGlyphs: Record<string, string> = {
  king: "\u265a", queen: "\u265b", rook: "\u265c", bishop: "\u265d", knight: "\u265e", pawn: "\u265f",
  amazon: "\u265b", arrow: "\u00d7", "king-disc": "\u2726",
};
const ink = "#594932";
const offset = (at: Vec3, z: number) => add(at, [0, 0, z]);
const sized = (x: number, y: number, z: number): BoardInstance["axes"] => [[x, 0, 0], [0, y, 0], [0, 0, z]];

function shape(mesh: MeshName, at: Vec3, x: number, y: number, z: number, color: string, vertex?: number): BoardInstance {
  return { mesh, at, axes: sized(x, y, z), color, vertex };
}

function text(at: Vec3, radius: number, glyph: string, color: string): BoardInstance {
  return { ...shape("quad", at, radius, radius, radius, color), glyph, overlay: true };
}

function line(a: Vec3, b: Vec3, width: number, color: string): BoardInstance {
  const direction = sub(b, a), axis = unit(direction);
  const side = unit(cross(Math.abs(axis[2]) > .9 ? [0, 1, 0] : up, axis));
  return { mesh: "rod", at: scale(add(a, b), .5), color,
    axes: [scale(side, width), scale(cross(axis, side), width), scale(axis, length(direction) / 2)] };
}

export function boardBase(info: GameInfo, layout: BoardLayout): BoardInstance[] {
  const { points, spacing: s, bounds } = layout, base: BoardInstance[] = [];
  if (info.boardStyle === "squares") {
    base.push(shape("box", [0, 0, -.13 * s], bounds[0], bounds[1], .105 * s, "#5b4937"));
    for (const [id, at] of points.entries()) {
      const [x, y] = info.board.vertices[id].position;
      const light = (x + y) % 2 !== 0;
      const color = info.id === "othello" ? (light ? "#5b9d79" : "#4a8c67") : (light ? "#eedfc2" : "#b8916c");
      base.push(shape("box", offset(at, -.012 * s), s / 2, s / 2, .013 * s, color, id));
    }
  } else if (info.boardStyle === "hexes") {
    const mesh = info.hexTiles?.orientation === "flat" ? "hexFlat" : "hexPoint";
    const r = .568 * s;
    const markers = new Map<number, number[]>();
    for (const mark of info.markers ?? []) {
      for (const id of mark.vertices) markers.set(id, [...(markers.get(id) ?? []), mark.color]);
    }
    for (const [id, at] of points.entries()) {
      base.push(shape(mesh, offset(at, -.075 * s), r, r, .075 * s, info.hexTiles?.colors?.[id] ?? "#e1cca5", id));
      for (const [index, color] of (markers.get(id) ?? []).entries()) {
        const dx = index === 0 ? -.28 * s : .28 * s;
        base.push({ ...shape(mesh, add(at, [dx, 0, .011 * s]), .078 * s, .078 * s, .008 * s, info.colors[color]), overlay: true });
      }
    }
  } else {
    const edgeWidth = .024 * s, size = .06 * s;
    for (const [a, b] of info.board.edges) {
      if (length(sub(points[a], points[b])) > 1e-7) base.push(line(points[a], points[b], edgeWidth, ink));
    }
    for (const [id, at] of points.entries()) base.push(shape("rod", at, size, size, size, ink, id));
  }
  addCoordinates(base, info, layout);
  return base;
}

function addCoordinates(base: BoardInstance[], info: GameInfo, layout: BoardLayout): void {
  const { points, spacing: s } = layout;
  if (info.hexTiles?.colors) {
    for (const [id, at] of points.entries()) {
      base.push(text(add(at, [0, -.34 * s, .005 * s]), .13 * s, info.board.vertices[id].label, ink));
    }
    return;
  }
  const size = rectangularDimensions(info);
  if (!size) return;
  const [width, height] = size, square = info.boardStyle === "squares";
  for (let x = 0; x < width; x++) {
    base.push(text(add(points[x], [square ? .34 * s : 0, (square ? -.34 : -.5) * s, .008 * s]),
      (square ? .14 : .23) * s, info.board.vertices[x].label.replace(/\d+$/, ""), ink));
  }
  for (let y = 0; y < height; y++) {
    base.push(text(add(points[y * width], [(square ? -.34 : -.5) * s, square ? .34 * s : 0, .008 * s]),
      (square ? .14 : .23) * s, String(y + 1), ink));
  }
  if (info.id !== "go" || width !== height || ![9, 13, 19].includes(width)
      || info.board.edges.length !== 2 * width * (width - 1)) return;
  const border = width === 9 ? 2 : 3, middle = (width - 1) / 2;
  for (const x of [border, middle, width - 1 - border]) {
    for (const y of [border, middle, width - 1 - border]) {
      if (width < 19 && (x === middle) !== (y === middle)) continue;
      base.push(shape("rod", offset(points[y * width + x], .015 * s), .09 * s, .09 * s, .005 * s, ink));
    }
  }
}

function pieces(at: Vec3, id: number, piece: PieceView, info: GameInfo, layout: BoardLayout, flip?: DiscFlip): BoardInstance[] {
  const s = layout.spacing, color = info.colors[piece.color];
  if (piece.proportions) {
    const center = offset(at, .080 * s);
    return [
      { ...shape("disc", center, .41 * s, .41 * s, .08 * s, color, id), fractions: piece.proportions },
      { ...shape("ring", offset(center, .076 * s), .42 * s, .42 * s, .19 * s, "#647c70", id), overlay: true },
    ];
  }
  if (piece.kind === "stone") {
    if (info.boardStyle === "hexes") {
      return [shape("sphere", offset(at, .17 * s), .35 * s, .35 * s, .17 * s, color, id)];
    }
    const radius = .41 * s;
    return [shape("sphere", at, radius, radius, radius, color, id)];
  }
  const symbol = pieceGlyphs[piece.kind];
  const token = info.boardStyle === "hexes" ? .40 : .37;
  const height = s * (symbol ? .138 : .092);
  const center = offset(at, height + .006 * s);
  const model = shape("disc", center, token * s, token * s, height,
    flip && flip.progress < .5 ? info.colors[flip.before] : color, id);
  if (flip) {
    const angle = Math.PI * flip.progress, c = Math.cos(angle), q = Math.sin(angle);
    return [{ ...model, at: offset(center, token * s * q),
      axes: [[token * s, 0, 0], [0, token * s * c, token * s * q], [0, -height * q, height * c]] }];
  }
  if (!symbol) return [model];
  const fill = piece.kind === "king-disc" ? "#d8a954" : piece.color === 0 && piece.kind !== "arrow" ? "#303139" : "#fff8e4";
  return [model, text(offset(center, height + .004 * s), .33 * s, symbol, fill)];
}

export function boardState(
  info: GameInfo, layout: BoardLayout, view?: BoardView, focus?: number,
  flips?: ReadonlyMap<number, DiscFlip>,
): { instances: BoardInstance[]; anchors: Vec3[] } {
  const { position, selected = [], enabled = [] } = view ?? {};
  const last = new Set(position?.lastVertices), draft = new Set(selected), legal = new Set(enabled);
  const highlight = new Set(position?.highlighted);
  const { points, spacing: s } = layout, instances: BoardInstance[] = [], anchors: Vec3[] = [];
  for (const { vertices, color } of position?.decoration?.faces ?? []) {
    for (const [at, first, second] of faceTriangles(vertices.map(vertex => offset(points[vertex], -.015 * s)))) {
      const a = sub(first, at), b = sub(second, at), normal = unit(cross(a, b));
      if (length(normal)) instances.push({ mesh: "triangle", at, axes: [a, b, normal], color: info.colors[color] });
    }
  }
  for (const [id, color] of (position?.decoration?.edgeColors ?? []).entries()) {
    if (color === null) continue;
    const [a, b] = info.board.edges[id];
    instances.push(line(offset(points[a], .018 * s), offset(points[b], .018 * s), .052 * s, info.colors[color]));
  }
  for (const [id, at] of points.entries()) {
    const piece = position?.pieces[id], graph = info.boardStyle === "graph";
    const geometry = piece ? pieces(at, id, piece, info, layout, flips?.get(id)) : [];
    instances.push(...geometry);
    anchors.push(geometry[0]?.at ?? at);
    if (graph && (!piece || piece.proportions)) {
      instances.push({ ...shape("pickSphere", at, .38 * s, .38 * s, .27 * s, ink, id), onlyPick: true });
    }
    const color = focus === id ? "#226aa2" : draft.has(id) ? "#1c775d" : highlight.has(id) ? "#d16b38"
      : last.has(id) ? "#d39945" : undefined;
    if (color) {
      const radius = s * (info.boardStyle === "squares" ? .48 : .49);
      instances.push({ ...shape("ring", offset(at, .09 * s), radius, radius, .34 * s, color),
        overlay: true });
    } else if (!piece && legal.has(id) && (info.id !== "chess" || draft.size)) {
      instances.push({ ...shape("rod", offset(at, .041 * s), .074 * s, .074 * s, .022 * s, "#4a7962"), overlay: true });
    }
  }
  return { instances, anchors };
}
