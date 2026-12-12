import type { PieceView } from "../../core/rules.js";
import type { BoardInfo, BoardView, PreparedBoard } from "./scene.js";

function describePiece(piece: PieceView | null, seats: readonly string[], custom?: PreparedBoard["describePiece"]): string {
  if (!piece) return "empty";
  const color = piece.label ?? seats[piece.color] ?? `color ${piece.color + 1}`;
  return custom?.(piece) ?? `${color} ${piece.kind}`;
}

function annotations(info: BoardInfo, position: BoardView["position"]): ReadonlyMap<number, string[]> {
  const labels = new Map<number, string[]>();
  const attach = (vertex: number, label: string) => {
    const entries = labels.get(vertex);
    if (entries) entries.push(label);
    else labels.set(vertex, [label]);
  };
  for (const mark of info.markers ?? []) {
    for (const id of mark.vertices) attach(id, mark.label);
  }
  for (const [id, color] of (position.decoration?.edgeColors ?? []).entries()) {
    if (color === null) continue;
    const [first, second] = info.board.edges[id];
    attach(first, `${info.seats[color]} line to ${info.board.vertices[second].label}`);
    attach(second, `${info.seats[color]} line to ${info.board.vertices[first].label}`);
  }
  for (const id of position.highlighted ?? []) attach(id, "highlighted");
  return labels;
}

export function describeBoard(
  info: BoardInfo, nodes: readonly HTMLButtonElement[], { position, enabled, selected }: BoardView,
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
