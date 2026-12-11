import type { PieceView } from "../core/rules.js";

const glyphs: Record<string, string> = { king: "♚", queen: "♛", rook: "♜", bishop: "♝", knight: "♞", pawn: "♟", amazon: "♛", arrow: "×" };

export function renderPiece(element: HTMLElement, piece: PieceView | null, colors: readonly string[], seats: readonly string[]): string {
  element.textContent = piece?.kind === "king-disc" ? "✦" : piece ? glyphs[piece.kind] ?? "" : "";
  element.className = "piece";
  element.style.setProperty("--piece-color", piece ? colors[piece.color] : "");
  if (!piece) return "empty";
  if (piece.kind === "arrow") return "blocked by an arrow";

  if (piece.kind === "stone") element.classList.add("stone");
  else if (piece.proportions) {
    const [black, white] = piece.proportions;
    element.classList.add("quantum-piece");
    element.style.setProperty("--black-end", `${black * 100}%`);
    element.style.setProperty("--occupied-end", `${(black + white) * 100}%`);
    return `black ${Math.round(black * 100)}%, white ${Math.round(white * 100)}%`;
  } else if (piece.kind === "disc" || piece.kind === "king-disc") {
    element.classList.add("disc");
  } else {
    element.classList.add(piece.color === 0 ? "light-piece" : "dark-piece");
  }
  const color = piece.label ?? (piece.kind === "stone" || piece.kind.includes("disc")
    ? seats[piece.color] ?? `color ${piece.color + 1}` : piece.color === 0 ? "white" : "black");
  return `${color} ${piece.kind}`;
}
