import type { ChatMessage, MatchListing, OnlineMatchPatch, OnlineMatchView } from "../match/protocol.js";
import type { RandomIndex } from "../core/chance.js";
import type { MatchSession } from "../match/session.js";
import type { User } from "./accounts.js";
import { HttpError } from "./errors.js";

export interface Slot {
  user: User | null;
  invitation: User | null;
}

export interface PendingRewind {
  proposal: number;
  target: number;
  requester: User;
  remaining: User[];
}

export interface RoomData {
  readonly sequence: number;
  readonly owner: User;
  readonly listed: boolean;
  readonly randomizeSeats?: boolean;
  readonly slots: Slot[];
  readonly rewind: PendingRewind | null;
  readonly draw?: User | null;
  readonly chat: ChatMessage[];
  readonly chatVersion?: number;
  readonly mode?: MatchListing["mode"];
  readonly cancelled?: boolean;
}

export class Room {
  readonly slots: Slot[];
  readonly chat: ChatMessage[];
  readonly owner: User;
  readonly listed: boolean;
  readonly randomizeSeats: boolean;
  sequence: number;
  rewind: PendingRewind | null;
  draw: User | null;
  chatVersion: number;
  cancelled: boolean;

  constructor(readonly id: string, readonly session: MatchSession, data: RoomData, private readonly now = Date.now) {
    this.slots = data.slots.map(slot => ({ ...slot }));
    this.chat = [...data.chat];
    this.owner = data.owner;
    this.listed = data.listed;
    this.randomizeSeats = data.randomizeSeats ?? false;
    this.sequence = data.sequence ?? 0;
    this.rewind = data.rewind && {
      ...data.rewind, proposal: data.rewind.proposal ?? session.revision, remaining: [...data.rewind.remaining],
    };
    this.draw = data.draw ?? null;
    this.chatVersion = data.chatVersion ?? 0;
    this.cancelled = data.cancelled ?? false;
  }

  serialize(): RoomData {
    const mode = this.mode;
    return {
      sequence: this.sequence, slots: this.slots, rewind: this.rewind,
      chat: this.chat, chatVersion: this.chatVersion, owner: this.owner, listed: this.listed, mode,
      draw: mode === "playing" ? this.draw : null,
      ...(this.randomizeSeats && { randomizeSeats: true }),
      ...(this.cancelled && { cancelled: true }),
    };
  }

  seat(user: User | undefined): number | null {
    if (!user) return null;
    const seat = this.slots.findIndex(slot => slot.user?.key === user.key);
    return seat >= 0 ? seat : null;
  }

  resolveSeats(random: RandomIndex): void {
    if (!this.randomizeSeats) return;
    for (let i = this.slots.length - 1; i > 0; i--) {
      const other = random(i + 1);
      [this.slots[i], this.slots[other]] = [this.slots[other], this.slots[i]];
    }
  }

  invited(user: User | undefined): boolean {
    return Boolean(user && this.slots.some(slot => slot.invitation?.key === user.key));
  }

  mayView(user: User | undefined): boolean {
    return this.listed || this.seat(user) !== null || this.invited(user) || this.owner.key === user?.key;
  }

  get mode(): MatchListing["mode"] {
    if (this.cancelled) return "cancelled";
    if (this.slots.some(slot => !slot.user)) return "waiting";
    return this.session.game.view(this.session.head).result ? "finished" : "playing";
  }

  private header(user: User | undefined): Omit<OnlineMatchView, "game" | "chat"> {
    if (!this.mayView(user)) throw new HttpError(404, "Match not found.");
    const mode = this.mode;
    const unresolved = this.randomizeSeats && (mode === "waiting" || mode === "cancelled");
    return {
      id: this.id, sequence: this.sequence, owner: this.owner.name, listed: this.listed, mode, revision: this.session.revision,
      randomizeSeats: this.randomizeSeats,
      serverTime: this.now(),
      viewerSeat: this.seat(user), chatVersion: this.chatVersion,
      seats: this.slots.map((slot, seat) => ({
        label: unresolved ? `Player ${seat + 1}` : this.session.game.info.seats[seat],
        user: slot.user?.name ?? null,
        reserved: mode === "waiting" && slot.invitation !== null,
        invited: mode === "waiting" && (user?.key === slot.invitation?.key || user?.key === this.owner.key)
          ? slot.invitation?.name ?? null : null,
      })),
      rewind: this.rewind && {
        proposal: this.rewind.proposal, target: this.rewind.target, requestedBy: this.rewind.requester.name,
        waitingFor: this.rewind.remaining.map(participant => participant.name),
      },
      draw: mode === "playing" && this.draw ? { offeredBy: this.draw.name } : null,
    };
  }

  view(user: User | undefined): OnlineMatchView {
    return { ...this.header(user), game: this.session.snapshot(), chat: this.chat };
  }

  stream(user: User | undefined, after?: number, chatVersion?: number): OnlineMatchView | OnlineMatchPatch {
    if (after === undefined || after >= this.session.game.size) return this.view(user);
    const header = this.header(user);
    const { title: _title, config: _config, ...record } = this.session.header();
    return { ...header, kind: "tree-patch", game: { ...record, start: after, nodes: this.session.game.eventsAfter(after) },
      ...(this.chatVersion !== chatVersion && { chat: this.chat }) };
  }

  requireSeat(user: User): number {
    const seat = this.seat(user);
    if (seat === null) throw new HttpError(403, "A player seat is required.");
    return seat;
  }

  checkRevision(revision: number) {
    if (revision !== this.session.revision) throw new HttpError(409, "The game changed. Review its current position.");
  }
}
