import type { OpenGame } from "../games/catalog.js";
import { button, element, label } from "./dom.js";
import { moveLabels } from "./history-labels.js";

const pageSize = 25;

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

interface HistoryLine {
  game: OpenGame;
  path: readonly number[];
  viewed: number;
  head: number;
}

export class HistoryPanel {
  private line?: HistoryLine;
  private page = 0;
  private readonly tree = element("move-tree");
  private readonly newest = element<HTMLButtonElement>("history-newest");
  private readonly newer = element<HTMLButtonElement>("history-newer");
  private readonly older = element<HTMLButtonElement>("history-older");
  private readonly oldest = element<HTMLButtonElement>("history-oldest");

  constructor(private readonly choose: (node: number) => void) {
    this.newest.onclick = () => this.showPage(0);
    this.newer.onclick = () => this.showPage(this.page - 1);
    this.older.onclick = () => this.showPage(this.page + 1);
    this.oldest.onclick = () => this.showPage(this.pages - 1);
  }

  private get pages(): number {
    return Math.ceil((this.line?.path.length ?? 0) / pageSize);
  }

  render(line: HistoryLine): void {
    const { game, path, viewed, head } = line;
    const previous = this.line;
    const samePath = previous?.game === game && previous.path === path;
    if (samePath && previous.viewed === viewed && previous.head === head) return;
    this.line = line;
    const continuations = game.describe(viewed).children;
    element("branch-choice").hidden = continuations.length < 2;
    if (continuations.length > 1) {
      element("branch-select").replaceChildren(new Option("Continuations", ""), ...continuations.map(child =>
        new Option(game.describe(child).label, String(child))));
    }
    const page = Math.floor((path.length - 1 - path.lastIndexOf(viewed)) / pageSize);
    if (samePath && this.page === page) updateHistorySelection(this.tree, viewed, head, previous);
    else this.showPage(page);
    element("history-count").textContent = `${path.length} ${path.length === 1 ? "position" : "positions"} on line`;
    const selected = this.tree.querySelector<HTMLElement>("[aria-current=step]");
    if (selected && !element("history-tab").hidden) {
      const panel = element("game-panel");
      const bounds = panel.getBoundingClientRect();
      const row = selected.getBoundingClientRect();
      const top = bounds.top + element("history-pages").offsetHeight;
      if (row.top < top) panel.scrollTop += row.top - top;
      else if (row.bottom > bounds.bottom) panel.scrollTop += row.bottom - bounds.bottom;
    }
  }

  private showPage(page: number): void {
    if (!this.line || page < 0 || page >= this.pages) return;
    this.page = page;
    this.newest.disabled = this.newer.disabled = page === 0;
    this.oldest.disabled = this.older.disabled = page === this.pages - 1;
    element("history-pages").hidden = this.pages <= 1;
    element("history-page").textContent = `${page + 1} / ${this.pages}`;
    if (!element("history-tab").hidden) element("game-panel").scrollTop = 0;
    renderPage(this.tree, this.line, page, this.choose);
  }
}

function renderPage(
  host: HTMLElement, { game, path, viewed, head }: HistoryLine, page: number, choose: (node: number) => void,
): void {
  const focused = host.querySelector<HTMLButtonElement>(":focus")?.dataset.node;
  const rows = document.createDocumentFragment();
  const info = game.info;
  const moveLabel = moveLabels.get(info.id);
  const selected: HTMLButtonElement[] = [];
  const start = path.length - 1 - page * pageSize;
  for (let index = start; index >= 0 && index > start - pageSize; index--) {
    const node = path[index];
    const alternatives = index === 0 ? [node] : game.describe(path[index - 1]).children;
    const row = label("li", "", "move-tree-row");
    for (const id of alternatives) {
      const entry = game.describe(id);
      const content = entry.move && moveLabel?.(info, entry.move);
      const item = button(content ?? entry.label, () => choose(id));
      item.dataset.node = String(id);
      item.title = `Position ${id}`;
      item.setAttribute("aria-pressed", String(id === node));
      stylePosition(item, id, viewed, head);
      row.append(item);
      if (id === node && alternatives.length > 1) selected.push(item);
    }
    rows.append(row);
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

function updateHistorySelection(
  host: HTMLElement, viewed: number, live: number, previous: { viewed: number; head: number },
): void {
  for (const id of new Set([viewed, live, previous.viewed, previous.head])) {
    const item = host.querySelector<HTMLButtonElement>(`[data-node="${id}"]`);
    if (item) stylePosition(item, id, viewed, live);
  }
}
