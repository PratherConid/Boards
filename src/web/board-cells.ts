import type { PieceView } from "../core/rules.js";
import type { OpenGame } from "../games/catalog.js";
import { renderPiece } from "./board-piece.js";

type GameInfo = OpenGame["info"];
type BoardPosition = ReturnType<OpenGame["view"]>;
const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");

export interface DrawnPosition {
  readonly position: BoardPosition;
  readonly available: ReadonlySet<number>;
  readonly draft: ReadonlySet<number>;
  readonly lastMove: ReadonlySet<number>;
  readonly highlighted: ReadonlySet<number>;
}

function samePiece(first: PieceView | null, second: PieceView | null): boolean {
  return first === second || !!(first && second && first.kind === second.kind && first.color === second.color
    && first.label === second.label && first.proportions?.[0] === second.proportions?.[0]
    && first.proportions?.[1] === second.proportions?.[1]);
}

function edgeDescriptions(info: GameInfo, position: BoardPosition): ReadonlyMap<number, string[]> {
  const descriptions = new Map<number, string[]>();
  if (!position.decoration) return descriptions;
  for (const [id, [first, second]] of info.board.edges.entries()) {
    const color = position.decoration.edgeColors[id];
    if (color === null) continue;
    for (const [at, other] of [[first, second], [second, first]]) {
      const edges = descriptions.get(at) ?? [];
      edges.push(`${info.seats[color]} line to ${info.board.vertices[other].label}`);
      descriptions.set(at, edges);
    }
  }
  return descriptions;
}

export function drawBoardCells(
  info: GameInfo, nodes: readonly HTMLButtonElement[], position: BoardPosition,
  enabled: readonly number[], picked: readonly number[], prior?: DrawnPosition,
): DrawnPosition {
  const available = new Set(enabled), draft = new Set(picked), lastMove = new Set(position.lastVertices);
  const highlighted = new Set(position.highlighted);
  const chess = info.id === "chess";
  const markTargets = !chess || draft.size > 0;
  const oldTargets = !chess || (prior?.draft.size ?? 0) > 0;
  const sameDecoration = position.decoration === prior?.position.decoration;
  const edges = edgeDescriptions(info, position);

  for (const [id, element] of nodes.entries()) {
    const piece = position.pieces[id];
    const previous = prior?.position.pieces[id];
    const legal = available.has(id), selected = draft.has(id), latest = lastMove.has(id), marked = highlighted.has(id);
    if (prior && sameDecoration && samePiece(piece, prior.position.pieces[id]) && legal === prior.available.has(id)
      && (!legal || markTargets === oldTargets) && selected === prior.draft.has(id)
      && latest === prior.lastMove.has(id) && marked === prior.highlighted.has(id)) continue;
    element.classList.toggle("legal", legal);
    element.classList.toggle("show-target", legal && markTargets);
    element.classList.toggle("selected", selected);
    element.classList.toggle("from-move", latest);
    element.classList.toggle("highlighted", marked);
    element.classList.toggle("has-piece", piece !== null);
    element.setAttribute("aria-pressed", String(selected));
    element.setAttribute("aria-disabled", String(!legal));
    const figure = element.firstElementChild as HTMLElement;
    const detail = renderPiece(figure, piece, info.colors, info.seats);
    if (!reducedMotion.matches && previous?.kind === "disc" && piece?.kind === "disc" && previous.color !== piece.color) {
      figure.animate([{ transform: "scaleX(.15)" }, { transform: "scaleX(1)" }], { duration: 180, easing: "ease-out" });
    }
    const text = [info.board.vertices[id].label, detail, element.dataset.markers, ...(edges.get(id) ?? []),
      marked ? "highlighted" : null].filter(Boolean).join(", ");
    element.setAttribute("aria-label", text);
    element.title = text;
  }
  return { position, available, draft, lastMove, highlighted };
}
