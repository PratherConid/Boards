import type { BoardGraph } from "../core/board.js";
import type { PositionView } from "../core/rules.js";
import type { TerminalPresentation } from "./presentation.js";

export function terminalBoard(
  board: BoardGraph, seats: readonly string[], view: PositionView, presentation?: TerminalPresentation,
): readonly string[] {
  const custom = presentation?.lines?.(board, seats, view);
  if (custom) return custom;
  const origin = board.vertices[0].position;
  const grid = board.vertices.every(({ position }) => position.length === 2
    && position.every((value, axis) => Number.isSafeInteger(value - origin[axis])));
  if (!grid) {
    const occupied = view.pieces.flatMap((piece, at) => piece ? [
      `${board.vertices[at].label} ${piece.label ?? piece.kind} (${piece.color + 1})`,
    ] : []);
    return [occupied.length ? occupied.join(" · ") : "Empty board"];
  }

  const rows = new Map<number, { file: number; symbol: string }[]>();
  let symbolWidth = 1;
  for (const [id, { position: [file, rank] }] of board.vertices.entries()) {
    const piece = view.pieces[id];
    const symbol = piece ? presentation?.symbol?.(piece) ?? String(piece.color + 1) : ".";
    symbolWidth = Math.max(symbolWidth, symbol.length);
    const row = rows.get(rank) ?? [];
    row.push({ file, symbol });
    rows.set(rank, row);
  }
  const ordered = [...rows.entries()].sort(([a], [b]) => b - a);
  const bottom = ordered.at(-1)![0];
  const rankWidth = String(ordered[0][0] - bottom + 1).length;
  return ordered.map(([rank, row]) => {
    const label = String(rank - bottom + 1).padStart(rankWidth);
    const cells = row.sort((a, b) => a.file - b.file).map(({ symbol }) => symbol.padStart(symbolWidth));
    return `${label}  ${cells.join(" ")}`;
  });
}
