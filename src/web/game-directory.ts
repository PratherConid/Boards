import type { AccountView, ActivityUpdate, ArchivePage, MatchListing, MatchStatus } from "../match/protocol.js";
import { DirectoryState } from "./directory-state.js";
import { element } from "./dom.js";
import { renderCards } from "./game-cards.js";

function request(card: MatchListing): string {
  if (card.request === "invitation") return "Invitation · Accept or decline";
  if (card.request === "rewind") return "Rewind requested";
  if (card.request === "draw") return "Draw offered";
  return "";
}

function status(card: MatchListing): string {
  if (card.mode === "waiting") return `${card.occupied}/${card.seats} seats · Waiting`;
  const state = card.mode === "finished" ? "Finished" : card.yourTurn ? "Your turn" : "Playing";
  return `${state} · Ply ${card.ply}`;
}

export class GameDirectory {
  private state = new DirectoryState();
  private user?: AccountView;
  private readonly more = element<HTMLButtonElement>("archive-more");

  constructor(
    private readonly open: (id: string) => Promise<void>,
    private readonly fetchArchive: (offset: number) => Promise<ArchivePage>,
  ) {
    element("browse-games").addEventListener("click", () => this.browse("games"));
    element("my-archive").addEventListener("click", () => this.browse("archive"));
    this.more.addEventListener("click", () => { void this.loadArchive(); });
  }

  reset(account: AccountView | null): void {
    this.user = account ?? undefined;
    element("account-label").textContent = this.user?.name ?? "Connect";
    element("online-section").hidden = !account;
    this.state = new DirectoryState();
    this.browse("games");
  }

  private browse(page: "games" | "archive"): void {
    this.state.browse(page);
    element("directory-error").textContent = "";
    element("archive-games").replaceChildren();
    this.render();
    if (this.state.browsingArchive) void this.loadArchive();
  }

  private async loadArchive(reconnect = false): Promise<void> {
    const state = this.state;
    const read = state.beginRead("archive", reconnect);
    const loaded = state.archive.length;
    this.more.disabled = true;
    if (!loaded) this.more.hidden = true;
    element("directory-error").textContent = "";
    try {
      // On reconnect, a game may have ended while the activity stream was down.
      // Keep the old list usable until we have all previously visible pages.
      const cards: MatchListing[] = [];
      let more: boolean;
      do {
        const page = await this.fetchArchive(reconnect ? cards.length : loaded);
        if (this.state !== state || !read.current()) return;
        cards.push(...page.matches);
        more = page.more;
      } while (reconnect && more && cards.length < loaded);
      read.apply(cards);
      this.more.hidden = !more;
      this.more.disabled = false;
      this.render();
    } catch (error) {
      if (this.state === state && read.current()) {
        element("directory-error").textContent = (error as Error).message;
        this.more.disabled = false;
      }
    }
  }

  beginRefresh() {
    const state = this.state;
    const read = state.beginRead("games");
    return (cards: readonly MatchListing[]) => {
      if (state === this.state && read.apply(cards)) this.render();
    };
  }

  select(match?: MatchStatus): void {
    if (this.state.select(match)) this.render();
  }

  receive(update: ActivityUpdate): void {
    this.state.receive(update);
    this.render();
    if (this.state.browsingArchive && "active" in update) void this.loadArchive(true);
  }

  private list(id: string, games: DirectoryState["games"], empty: string): void {
    const cards = games.map(({ card, unread }) => {
      const notice = request(card) || (unread ? "Updated" : "");
      const detail = card.request === "invitation" ? notice
        : [notice, status(card), card.following ? "Following" : ""].filter(Boolean).join(" · ");
      return { id: card.id, title: card.title, attention: !!notice, detail };
    });
    renderCards(element(id), cards, this.state.current, matchId => {
      const state = this.state;
      element("directory-error").textContent = "";
      void this.open(matchId).catch(error => {
        if (state === this.state) element("directory-error").textContent = (error as Error).message;
      });
    }, empty);
  }

  private render(): void {
    const games = this.state.games;
    const notices = games.filter(({ card, unread }) => card.request || unread).length;
    const archive = this.state.browsingArchive;
    element("archive").hidden = !archive;
    element("online-games").hidden = archive;
    element("browse-games").setAttribute("aria-pressed", String(!archive));
    element("my-archive").setAttribute("aria-pressed", String(archive));
    element("connect").title = this.user
      ? `Account ${this.user.name}` + (notices ? " · See updates in Games → Online" : "")
      : "Connect for online play";
    const notice = element("online-notice");
    const text = notices ? ` (${notices})` : "";
    if (notice.textContent !== text) notice.textContent = text;
    this.list("online-games", games, "No games waiting or in progress.");
    if (archive) this.list("archive-games", this.state.archive, "No finished games yet.");
  }
}
