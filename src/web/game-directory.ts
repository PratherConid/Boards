import type { AccountView, ActivityUpdate, ArchivePage, MatchListing } from "../match/protocol.js";
import { button, element, label } from "./dom.js";

type MatchStatus = Pick<MatchListing, "id" | "mode">;

function active(match: MatchStatus): boolean {
  return match.mode === "waiting" || match.mode === "playing";
}

function request(card: MatchListing): string {
  if (card.invitation) return "Invitation · Accept or decline";
  if (card.vote) return "Rewind requested";
  if (card.drawOffer) return "Draw offered";
  return "";
}

function status(card: MatchListing): string {
  if (card.mode === "waiting") return `${card.occupied}/${card.seats} seats · Waiting`;
  const state = card.mode === "finished" ? "Finished" : card.yourTurn ? "Your turn" : "Playing";
  return `${state} · Ply ${card.ply}`;
}

/** Keep account activity separate from discovery and from the open game. */
export class GameDirectory {
  private readonly tracked = new Map<string, MatchListing>();
  private readonly unread = new Set<string>();
  private readonly endedSinceRefresh = new Set<string>();
  private recent: readonly MatchListing[] = [];
  private user?: AccountView;
  private current?: MatchStatus;
  private archiveRequest = 0;
  private archived = new Map<string, MatchListing>();
  private readonly more = element<HTMLButtonElement>("archive-more");

  constructor(
    private readonly open: (id: string) => void,
    private readonly fetchArchive: (offset: number) => Promise<ArchivePage>,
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
    this.endedSinceRefresh.clear();
    this.tracked.clear();
    this.unread.clear();
    this.archived.clear();
    element("archive-games").replaceChildren();
    this.browse();
    this.render();
  }

  private browse(): void {
    this.archiveRequest++;
    this.toggleArchive(false);
  }

  private toggleArchive(open: boolean): void {
    element("archive").hidden = !open;
    element("online-games").hidden = open;
    element("directory-error").textContent = "";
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
      this.renderArchive();
      this.more.hidden = !page.more;
    } catch (error) {
      if (request === this.archiveRequest) element("directory-error").textContent = (error as Error).message;
    } finally {
      if (request === this.archiveRequest) this.more.disabled = false;
    }
  }

  select(match?: MatchStatus): void {
    if (this.current?.id === match?.id && this.current?.mode === match?.mode) return;
    this.current = match && { id: match.id, mode: match.mode };
    if (match) {
      this.unread.delete(match.id);
      // Spectators can receive a board update without an account activity card.
      if (!active(match)) this.end(match.id);
    }
    this.render();
    this.renderArchive();
  }

  discover(matches: readonly MatchListing[]): void {
    // A directory request can already be in flight when a game ends.
    const recent = matches.filter(card => active(card) && !this.endedSinceRefresh.has(card.id));
    this.endedSinceRefresh.clear();
    if (JSON.stringify(recent) === JSON.stringify(this.recent)) return;
    this.recent = recent;
    this.render();
  }

  receive(update: ActivityUpdate): void {
    if ("active" in update) {
      const activeIds = new Set(update.active.map(card => card.id));
      for (const id of this.tracked.keys()) if (!activeIds.has(id)) this.forget(id);
      for (const card of update.active) this.track(card, false);
    } else if (!update.match) {
      this.forget(update.id);
      if (this.archived.delete(update.id)) this.renderArchive();
    } else if (active(update.match)) this.track(update.match, true);
    else {
      this.end(update.id);
      if (update.match.mode === "finished" && !element("archive").hidden) {
        this.archived.delete(update.id);
        this.archived = new Map([[update.id, update.match], ...this.archived]);
        this.renderArchive();
      }
    }
    this.render();
  }

  private end(id: string): void {
    this.endedSinceRefresh.add(id);
    this.forget(id);
  }

  private forget(id: string): void {
    this.tracked.delete(id);
    this.unread.delete(id);
    this.recent = this.recent.filter(card => card.id !== id);
  }

  private track(card: MatchListing, notify: boolean): void {
    const previous = this.tracked.get(card.id);
    if (previous && previous.sequence > card.sequence) return;
    if (card.id !== this.current?.id && previous?.sequence !== card.sequence && (previous || (notify && !card.following))) {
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
      const details = game.invitation ? notice : [notice, status(game), game.following ? "Following" : ""].filter(Boolean).join(" · ");
      const description = card.lastElementChild!;
      if (description.textContent !== details) description.textContent = details;
      card.classList.toggle("current", this.current?.id === game.id);
      card.classList.toggle("attention", !!notice);
      const position = container.children.item(index);
      if (position !== card) container.insertBefore(card, position);
    });
    for (const stale of existing.values()) stale.remove();
    if (restore && focused?.isConnected && document.activeElement !== focused) focused.focus({ preventScroll: true });
  }

  private render(): void {
    const tracked = [...this.tracked.values()];
    const priority = (card: MatchListing) => card.invitation ? 4 : request(card) ? 3 : this.unread.has(card.id) ? 2 : Number(card.yourTurn);
    tracked.sort((a, b) => priority(b) - priority(a));
    const notices = tracked.filter(card => request(card) || this.unread.has(card.id)).length;
    element("account-label").textContent = this.user?.name ?? "Connect";
    element("connect").title = this.user
      ? `Account ${this.user.name}` + (notices ? " · See updates in Games → Online" : "")
      : "Connect for online play";
    const notice = element("online-notice");
    const text = notices ? ` (${notices})` : "";
    if (notice.textContent !== text) notice.textContent = text;
    const ids = new Set(tracked.map(card => card.id));
    this.list("online-games", [...tracked, ...this.recent.filter(card => !ids.has(card.id))], "No games waiting or in progress.");
  }

  private renderArchive(): void {
    if (!element("archive").hidden) this.list("archive-games", [...this.archived.values()], "No finished games yet.");
  }
}
