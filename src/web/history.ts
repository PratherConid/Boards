import type { OpenGame } from "../games/catalog.js";
import { button, element, label } from "./dom.js";
import { moveLabels } from "./history-labels.js";

const pageSize = 25;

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
  private readonly tab = element("history-tab");
  private readonly tree = element("move-tree");
  private revealFrame?: number;
  private readonly newest = element<HTMLButtonElement>("history-newest");
  private readonly newer = element<HTMLButtonElement>("history-newer");
  private readonly older = element<HTMLButtonElement>("history-older");
  private readonly oldest = element<HTMLButtonElement>("history-oldest");

  constructor(private readonly choose: (node: number) => void) {
    new ResizeObserver(() => this.revealSelection()).observe(this.tab);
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
    element("history-count").textContent = `${path.length} ${path.length === 1 ? "position" : "positions"} on line`;
    if (samePath && this.page === page) {
      updateHistorySelection(this.tree, viewed, head, previous);
      this.scheduleReveal();
    } else this.showPage(page, previous?.game !== game || this.page !== page);
  }

  private scheduleReveal(): void {
    // A tab can hide and reopen within one frame, without a resize notification.
    if (this.revealFrame !== undefined) return;
    this.revealFrame = requestAnimationFrame(() => {
      this.revealFrame = undefined;
      this.revealSelection();
    });
  }

  private revealSelection(): void {
    if (!this.tab.clientHeight) return;
    for (const item of this.tree.querySelectorAll<HTMLElement>("[aria-pressed=true]")) {
      const row = item.parentElement!;
      const right = item.offsetLeft + item.offsetWidth;
      if (item.offsetLeft < row.scrollLeft) row.scrollLeft = item.offsetLeft;
      else if (right > row.scrollLeft + row.clientWidth) row.scrollLeft = right - row.clientWidth;
    }
    const selected = this.tree.querySelector<HTMLElement>("[aria-current=step]");
    if (!selected) return;
    const bounds = this.tab.getBoundingClientRect();
    const row = selected.getBoundingClientRect();
    const top = bounds.top + element("history-pages").offsetHeight;
    if (row.top < top) this.tab.scrollTop += row.top - top;
    else if (row.bottom > bounds.bottom) this.tab.scrollTop += row.bottom - bounds.bottom;
  }

  private showPage(page: number, resetScroll = true): void {
    if (!this.line || page < 0 || page >= this.pages) return;
    this.page = page;
    this.newest.disabled = this.newer.disabled = page === 0;
    this.oldest.disabled = this.older.disabled = page === this.pages - 1;
    element("history-pages").hidden = this.pages <= 1;
    element("history-page").textContent = `${page + 1} / ${this.pages}`;
    if (resetScroll) this.tab.scrollTop = 0;
    renderPage(this.tree, this.line, page, this.choose);
    this.scheduleReveal();
  }
}

function renderPage(
  host: HTMLElement, { game, path, viewed, head }: HistoryLine, page: number, choose: (node: number) => void,
): void {
  const focused = host.querySelector<HTMLButtonElement>(":focus")?.dataset.node;
  const rows = document.createDocumentFragment();
  const info = game.info;
  const moveLabel = moveLabels.get(info.id);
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
    }
    rows.append(row);
  }
  host.replaceChildren(rows);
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
