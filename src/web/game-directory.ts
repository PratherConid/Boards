import type { AccountView, ActivityUpdate, ArchivePage, MatchListing } from "../match/protocol.js";
import { button, element, label } from "./dom.js";

function request(card: MatchListing): string {
  if (card.invitation) return "Invitation";
  if (card.vote) return "Rewind requested";
  if (card.drawOffer) return "Draw offered";
  return "";
}

function status(card: MatchListing): string {
  if (card.mode === "waiting") return `${card.occupied}/${card.seats} seats · Waiting`;
  if (card.mode === "cancelled") return "Room closed";
  const state = card.mode === "finished" ? "Finished" : card.yourTurn ? "Your turn" : "Playing";
  return `${state} · Ply ${card.ply}`;
}

/** Keep account activity separate from discovery and from the open game. */
export class GameDirectory {
  private readonly tracked = new Map<string, MatchListing>();
  private readonly unread = new Set<string>();
  private recent: readonly MatchListing[] = [];
  private user?: AccountView;
  private current?: string;
  private archiveRequest = 0;
  private readonly archived = new Map<string, MatchListing>();
  private readonly more = element<HTMLButtonElement>("archive-more");

  constructor(
    private readonly open: (id: string) => void,
    private readonly fetchArchive: (offset: number) => Promise<ArchivePage>,
    private readonly report: (message: string) => void,
  ) {
    element("browse-games").addEventListener("click", () => this.browse());
    element("my-archive").addEventListener("click", () => {
      this.toggleArchive(true);
      this.archived.clear();
      element("archive-games").replaceChildren();
      void this.loadArchive(0);
    });
    this.more.addEventListener("click", () => { void this.loadArchive(this.archived.size); });
  }

  reset(account: AccountView | null): void {
    this.user = account ?? undefined;
    this.recent = [];
    this.tracked.clear();
    this.unread.clear();
    this.archived.clear();
    element("archive-games").replaceChildren();
    this.browse();
    this.render();
  }

  browse(): void {
    this.archiveRequest++;
    this.toggleArchive(false);
  }

  private toggleArchive(open: boolean): void {
    element("archive").hidden = !open;
    element("lobby-games").hidden = open;
    element("browse-games").setAttribute("aria-pressed", String(!open));
    element("my-archive").setAttribute("aria-pressed", String(open));
  }

  private async loadArchive(offset: number): Promise<void> {
    const request = ++this.archiveRequest;
    this.more.disabled = true;
    if (offset === 0) this.more.hidden = true;
    try {
      const page = await this.fetchArchive(offset);
      if (request !== this.archiveRequest) return;
      for (const match of page.matches) this.archived.set(match.id, match);
      this.list("archive-games", [...this.archived.values()], "No finished games yet.");
      this.more.hidden = !page.more;
    } catch (error) {
      if (request === this.archiveRequest) this.report((error as Error).message);
    } finally {
      if (request === this.archiveRequest) this.more.disabled = false;
    }
  }

  select(id?: string): void {
    this.current = id;
    if (id) this.unread.delete(id);
    for (const [key, card] of this.tracked) {
      if (key !== id && !this.unread.has(key) && (card.mode === "finished" || card.mode === "cancelled")) {
        this.tracked.delete(key);
      }
    }
    this.render();
  }

  discover(matches: readonly MatchListing[]): void {
    if (JSON.stringify(matches) === JSON.stringify(this.recent)) return;
    this.recent = matches;
    this.render();
  }

  receive(update: ActivityUpdate): void {
    if ("active" in update) {
      const activeIds = new Set(update.active.map(card => card.id));
      for (const [id, card] of this.tracked) {
        if (!activeIds.has(id) && (card.mode === "waiting" || card.mode === "playing")) this.forget(id);
      }
      for (const card of update.active) this.track(card, false);
    } else if (update.match) this.track(update.match, true);
    else this.forget(update.id);
    this.render();
  }

  private forget(id: string): void {
    this.tracked.delete(id);
    this.unread.delete(id);
    this.recent = this.recent.filter(card => card.id !== id);
  }

  private track(card: MatchListing, notify: boolean): void {
    const previous = this.tracked.get(card.id);
    if (previous && previous.sequence > card.sequence) return;
    if (card.id !== this.current && previous?.sequence !== card.sequence && (previous || (notify && !card.following))) {
      this.unread.add(card.id);
    }
    this.tracked.set(card.id, card);
  }

  private list(id: string, games: readonly MatchListing[], empty: string): void {
    const container = element(id);
    const focused = document.activeElement as HTMLElement | null;
    const restore = container.contains(focused) && focused?.dataset.match;
    if (!games.length) {
      container.replaceChildren(label("p", empty, "panel-note"));
      return;
    }
    const existing = new Map([...container.querySelectorAll("button")].map(card => [card.dataset.match, card]));
    if (!existing.size) container.replaceChildren();
    games.forEach((game, index) => {
      let card = existing.get(game.id);
      if (!card) {
        card = button("", () => this.open(game.id));
        card.dataset.match = game.id;
        card.append(label("strong", game.title), label("span", ""));
      }
      existing.delete(game.id);
      const notice = request(game) || (this.unread.has(game.id) ? "Updated" : "");
      const details = [notice, status(game), game.following ? "Following" : ""].filter(Boolean).join(" · ");
      const description = card.lastElementChild!;
      if (description.textContent !== details) description.textContent = details;
      card.classList.toggle("current", this.current === game.id);
      card.classList.toggle("attention", !!notice);
      const position = container.children.item(index);
      if (position !== card) container.insertBefore(card, position);
    });
    for (const stale of existing.values()) stale.remove();
    if (restore && focused?.isConnected && document.activeElement !== focused) focused.focus({ preventScroll: true });
  }

  private render(): void {
    const tracked = [...this.tracked.values()].filter(card =>
      card.mode === "waiting" || card.mode === "playing" || this.unread.has(card.id) || card.id === this.current);
    const priority = (card: MatchListing) => request(card) ? 3 : this.unread.has(card.id) ? 2 : Number(card.yourTurn);
    tracked.sort((a, b) => priority(b) - priority(a));
    const notices = tracked.filter(card => request(card) || this.unread.has(card.id)).length;
    const connect = element("connect");
    connect.textContent = this.user ? this.user.name + (notices ? ` (${notices})` : "") : "Connect";
    connect.title = this.user ? `Account ${this.user.name} · ${notices} games with updates` : "Connect for online play";
    this.list("online-games", tracked, "No active games.");
    const ids = new Set(tracked.map(card => card.id));
    this.list("lobby-games", [...tracked, ...this.recent.filter(card => !ids.has(card.id))], "No online games yet.");
  }
}
