import type { PieceView } from "../../core/rules.js";
import type { Vec3 } from "./geometry.js";
import type { BoardFrameInput, BoardInfo, PreparedBoard } from "./scene.js";

// Keep button coordinates in board space. Using several CSS pixels per board
// unit preserves subpixel precision when the browser lays out the buttons.
const units = 256;

export function positionControls(
  nodes: readonly HTMLButtonElement[], previous: readonly Vec3[], anchors: readonly Vec3[],
): void {
  for (let id = 0; id < nodes.length; id++) {
    const [x, y, z] = anchors[id], before = previous[id];
    if (before?.[0] !== x) nodes[id].style.left = `${x * units}px`;
    if (before?.[1] !== y) nodes[id].style.top = `${y * units}px`;
    if (before?.[2] !== z) nodes[id].style.transform = z ? `translate3d(-50%, -50%, ${z * units}px)` : "";
  }
}

export function controlTransform(matrix: Float32Array, width: number, height: number): string {
  // The layer originates at the viewport center. Convert clip space to CSS
  // pixels with a downward Y axis, using the same perspective as the canvas.
  return `scale3d(${width / 2}, ${-height / 2}, 1) matrix3d(${matrix.join(",")}) scale3d(${1 / units}, ${1 / units}, ${1 / units})`;
}

function describePiece(piece: PieceView | null, seats: readonly string[], custom?: PreparedBoard["describePiece"]): string {
  if (!piece) return "empty";
  const color = piece.label ?? seats[piece.color] ?? `color ${piece.color + 1}`;
  return custom?.(piece) ?? `${color} ${piece.kind}`;
}

function annotations(info: BoardInfo, position: BoardFrameInput["position"]): ReadonlyMap<number, string[]> {
  const labels = new Map<number, string[]>();
  const attach = (vertex: number, label: string) => {
    const entries = labels.get(vertex);
    if (entries) entries.push(label);
    else labels.set(vertex, [label]);
  };
  for (const mark of info.markers ?? []) {
    for (const id of mark.vertices) attach(id, mark.label);
  }
  const edges = "decoration" in position ? position.decoration.edgeColors : [];
  for (const [id, color] of edges.entries()) {
    if (color === null) continue;
    const [first, second] = info.board.edges[id];
    attach(first, `${info.seats[color]} line to ${info.board.vertices[second].label}`);
    attach(second, `${info.seats[color]} line to ${info.board.vertices[first].label}`);
  }
  for (const id of position.highlighted ?? []) attach(id, "highlighted");
  return labels;
}

export function describeBoard(
  info: BoardInfo, nodes: readonly HTMLButtonElement[], { position, enabled, selected }: BoardFrameInput,
  custom?: PreparedBoard["describePiece"],
): void {
  const available = new Set(enabled), draft = new Set(selected), labels = annotations(info, position);
  for (const [id, node] of nodes.entries()) {
    const piece = position.pieces[id];
    const text = [info.board.vertices[id].label, describePiece(piece, info.seats, custom),
      ...(piece?.captureTarget ? ["capture target"] : []), ...(labels.get(id) ?? [])].join(", ");
    if (node.getAttribute("aria-label") !== text) node.setAttribute("aria-label", text);
    const disabled = String(!available.has(id)), pressed = String(draft.has(id));
    if (node.getAttribute("aria-disabled") !== disabled) node.setAttribute("aria-disabled", disabled);
    if (node.getAttribute("aria-pressed") !== pressed) node.setAttribute("aria-pressed", pressed);
  }
}
