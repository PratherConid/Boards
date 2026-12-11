import type { PieceView } from "../core/rules.js";
import type { BoardPosition, GameInfo } from "./board-layout.js";

function describePiece(piece: PieceView | null, seats: readonly string[]): string {
  if (!piece) return "empty";
  if (piece.kind === "arrow") return "blocked by an arrow";
  if (piece.proportions) {
    const [black, white] = piece.proportions;
    return `black ${Math.round(black * 100)}%, white ${Math.round(white * 100)}%`;
  }
  const color = piece.label ?? seats[piece.color] ?? `color ${piece.color + 1}`;
  return `${color} ${piece.kind}`;
}

function annotations(info: GameInfo, position: BoardPosition): ReadonlyMap<number, string[]> {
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
  info: GameInfo, nodes: readonly HTMLButtonElement[], position: BoardPosition,
  enabled: readonly number[], selected: readonly number[],
): void {
  const available = new Set(enabled), draft = new Set(selected), labels = annotations(info, position);
  for (const [id, node] of nodes.entries()) {
    const text = [info.board.vertices[id].label, describePiece(position.pieces[id], info.seats), ...(labels.get(id) ?? [])].join(", ");
    if (node.getAttribute("aria-label") !== text) node.setAttribute("aria-label", text);
    const disabled = String(!available.has(id)), pressed = String(draft.has(id));
    if (node.getAttribute("aria-disabled") !== disabled) node.setAttribute("aria-disabled", disabled);
    if (node.getAttribute("aria-pressed") !== pressed) node.setAttribute("aria-pressed", pressed);
  }
}
