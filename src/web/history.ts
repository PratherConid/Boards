import type { OpenGame } from "../games/catalog.js";
import { button, label } from "./dom.js";

export function preferredChild(game: OpenGame, node: number, path: ReadonlyMap<number, number>, live: number): number | undefined {
  const children = game.describe(node).children;
  if (children.length < 2) return children[0];
  const chosen = path.get(node);
  if (chosen !== undefined && children.includes(chosen)) return chosen;
  let at = game.describe(live);
  while (at.parent !== null && at.parent !== node) at = game.describe(at.parent);
  return at.parent === node ? at.id : children[0];
}

function styleRow(row: HTMLButtonElement, id: number, viewed: number, live: number, children: number): void {
  row.classList.toggle("selected", id === viewed);
  row.setAttribute("aria-current", id === viewed ? "step" : "false");
  const old = row.querySelector(".tree-indicator");
  const text = id === live ? "Live" : children > 1 ? `${children} lines` : "";
  if (old && text) old.textContent = text;
  else if (old) old.remove();
  else if (text) row.append(label("span", text, "tree-indicator"));
}

export function renderHistory(
  host: HTMLElement, game: OpenGame, viewed: number, live: number, choose: (node: number) => void,
): void {
  const focused = (document.activeElement as HTMLElement | null)?.dataset.node;
  const stack = [{ node: 0, indent: 0 }];
  const rows = document.createDocumentFragment();
  while (stack.length) {
    const { node, indent } = stack.pop()!;
    const entry = game.describe(node);
    const child = button(entry.label, () => choose(node));
    child.dataset.node = String(node);
    child.title = `Position ${node}`;
    child.style.setProperty("--branch-indent", String(Math.min(indent, 4)));
    styleRow(child, node, viewed, live, entry.children.length);
    rows.append(child);
    for (const [index, child] of [...entry.children.entries()].reverse()) {
      stack.push({ node: child, indent: indent + (index > 0 ? 1 : 0) });
    }
  }
  host.replaceChildren(rows);
  if (focused) host.querySelector<HTMLButtonElement>(`[data-node="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true });
}

export function updateHistorySelection(
  host: HTMLElement, game: OpenGame, viewed: number, live: number, previous: { viewed: number; head: number },
): void {
  for (const id of new Set([viewed, live, previous.viewed, previous.head])) {
    const row = host.querySelector<HTMLButtonElement>(`[data-node="${id}"]`);
    if (row) styleRow(row, id, viewed, live, game.describe(id).children.length);
  }
}
