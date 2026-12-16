import type { ActivityUpdate, MatchListing, MatchStatus } from "../match/protocol.js";

type Page = "games" | "archive";
interface Entry { card: MatchListing; unread: boolean }
interface Read { changed: Set<string>; receivedActive: boolean }

function active({ mode }: MatchStatus): boolean {
  return mode === "waiting" || mode === "playing";
}

function priority({ card, unread }: Entry): number {
  if (!card.tracked) return -1;
  if (card.request) return card.request === "invitation" ? 4 : 3;
  return unread ? 2 : Number(card.yourTurn);
}

/** One record per match. A directory page supplies order and membership, never a second copy. */
export class DirectoryState {
  private readonly entries = new Map<string, Entry>();
  private archiveOrder: string[] = [];
  private readonly reads = new Map<Page, Read>();
  private selected?: string;
  private page: Page = "games";

  get current() { return this.selected; }
  get browsingArchive() { return this.page === "archive"; }
  get games() {
    return [...this.entries.values()].filter(entry => active(entry.card)).sort((a, b) => priority(b) - priority(a));
  }
  get archive() { return this.archiveOrder.map(id => this.entries.get(id)!); }

  browse(page: Page): void {
    this.page = page;
    this.reads.delete("archive");
    this.clearArchive();
  }

  private clearArchive(keep = new Set<string>()): void {
    for (const id of this.archiveOrder) if (!keep.has(id)) this.entries.delete(id);
    this.archiveOrder = this.archiveOrder.filter(id => keep.has(id));
  }

  /** An activity event can remove a row while an older HTTP response is in flight. */
  beginRead(page: Page, replaceArchive = false) {
    const read: Read = { changed: new Set(), receivedActive: false };
    this.reads.set(page, read);
    const current = () => this.reads.get(page) === read;
    const apply = (cards: readonly MatchListing[]) => {
      if (!current()) return false;
      this.reads.delete(page);
      const { changed, receivedActive } = read;
      if (page === "games") {
        const recent = new Set(cards.map(card => card.id));
        for (const [id, { card }] of this.entries) {
          if (!card.tracked && !recent.has(id) && !changed.has(id)) this.entries.delete(id);
        }
      } else if (replaceArchive) this.clearArchive(changed);
      for (const card of cards) {
        if (changed.has(card.id)) continue;
        if (page === "games") {
          if (!active(card) || (receivedActive && card.tracked)) continue;
        } else if (card.mode !== "finished" || this.entries.get(card.id)?.card.mode === "finished") continue;
        this.store(card, false, page === "archive");
      }
      return true;
    };
    return { current, apply };
  }

  private changed(id: string): void {
    for (const read of this.reads.values()) read.changed.add(id);
  }

  private remove(id: string): void {
    if (this.entries.get(id)?.card.mode === "finished") {
      this.archiveOrder = this.archiveOrder.filter(key => key !== id);
    }
    this.entries.delete(id);
  }

  private store(card: MatchListing, notify: boolean, append = false): void {
    const previous = this.entries.get(card.id);
    if (previous && (previous.card.sequence > card.sequence || (previous.card.mode === "finished" && active(card)))) return;
    if (!active(card)) {
      this.remove(card.id);
      if (card.mode !== "finished" || !card.tracked || !this.browsingArchive) return;
      if (append) this.archiveOrder.push(card.id);
      else this.archiveOrder.unshift(card.id);
    }
    const updated = previous ? previous.card.sequence < card.sequence : notify && !card.following;
    const unread = active(card) && card.tracked && card.id !== this.selected && (previous?.unread || updated);
    this.entries.set(card.id, { card, unread });
  }

  receive(update: ActivityUpdate): void {
    if ("active" in update) {
      // The stream includes every tracked game. A recent-games response is capped
      // and may still contain invitations revoked before this connection opened.
      const read = this.reads.get("games");
      if (read) read.receivedActive = true;
      const ids = new Set(update.active.map(card => card.id));
      for (const [id, { card }] of this.entries) {
        if (card.tracked && active(card) && !ids.has(id)) {
          this.remove(id);
        }
      }
      for (const card of update.active) {
        this.changed(card.id);
        this.store(card, false);
      }
    } else {
      this.changed(update.id);
      if (update.match) this.store(update.match, true);
      else this.remove(update.id);
    }
  }

  /** A spectator may receive the board event without a matching account event. */
  select(status?: MatchStatus): boolean {
    const switched = this.selected !== status?.id;
    this.selected = status?.id;
    if (!status) return switched;
    const { id, mode, sequence, following, tracked, request, occupied, yourTurn, ply } = status;
    const entry = this.entries.get(id);
    if (!active(status)) this.reads.get("games")?.changed.add(id);
    if (!entry) return switched;
    entry.unread = false;
    if (entry.card.sequence > sequence || (entry.card.sequence === sequence && entry.card.following === following)) return switched;
    this.changed(id);
    this.store({ ...entry.card, mode, sequence, following, tracked, request, occupied, yourTurn, ply }, false);
    return true;
  }
}
