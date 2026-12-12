import type { OpenGame } from "../games/catalog.js";
import { button, label } from "./dom.js";

export function branchPath(game: OpenGame, node: number): number[] {
  const chosen = game.describe(node);
  const path = [node];
  for (let parent = chosen.parent; parent !== null; parent = game.describe(parent).parent) path.push(parent);
  path.reverse();
  for (let child = chosen.children[0]; child !== undefined; child = game.describe(child).children[0]) path.push(child);
  return path;
}

/** Stay on the selected line. A move and its resolved chance event can share a ply. */
export function jumpByPlies(game: OpenGame, path: readonly number[], viewed: number, delta: number): number {
  const target = game.view(viewed).ply + delta;
  if (target <= 0) return path[0];
  let index = path.indexOf(viewed);
  while (index > 0 && game.view(path[index]).ply > target) index--;
  while (index + 1 < path.length && game.view(path[index + 1]).ply <= target) index++;
  return path[index];
}

function stylePosition(item: HTMLButtonElement, id: number, viewed: number, live: number): void {
  if (id === viewed) item.setAttribute("aria-current", "step");
  else item.removeAttribute("aria-current");
  const badge = item.querySelector(".tree-indicator");
  if (id === live && !badge) item.append(label("span", "Live", "tree-indicator"));
  else if (id !== live) badge?.remove();
}

export function renderHistory(
  host: HTMLElement, game: OpenGame, path: readonly number[], viewed: number, live: number, choose: (node: number) => void,
): void {
  const focused = host.querySelector<HTMLButtonElement>(":focus")?.dataset.node;
  const rows = document.createDocumentFragment();
  const selected: HTMLButtonElement[] = [];
  let alternatives: readonly number[] = [0];
  for (const node of path) {
    const row = label("li", "", "move-tree-row");
    for (const id of alternatives) {
      const item = button(game.describe(id).label, () => choose(id));
      item.dataset.node = String(id);
      item.title = `Position ${id}`;
      item.setAttribute("aria-pressed", String(id === node));
      stylePosition(item, id, viewed, live);
      row.append(item);
      if (id === node && alternatives.length > 1) selected.push(item);
    }
    rows.append(row);
    alternatives = game.describe(node).children;
  }
  host.replaceChildren(rows);
  for (const item of selected) {
    const row = item.parentElement!;
    if (item.offsetLeft + item.offsetWidth > row.clientWidth) {
      row.scrollLeft = item.offsetLeft + item.offsetWidth - row.clientWidth;
    }
  }
  if (focused) host.querySelector<HTMLButtonElement>(`[data-node="${CSS.escape(focused)}"]`)?.focus({ preventScroll: true });
}

export function updateHistorySelection(
  host: HTMLElement, viewed: number, live: number, previous: { viewed: number; head: number },
): void {
  for (const id of new Set([viewed, live, previous.viewed, previous.head])) {
    const item = host.querySelector<HTMLButtonElement>(`[data-node="${id}"]`);
    if (item) stylePosition(item, id, viewed, live);
  }
}
