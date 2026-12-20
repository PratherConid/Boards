import type { MatchActions, MatchStatus } from "../match/protocol.js";
import type { User } from "./accounts.js";
import type { RoomSummary } from "./room-state.js";

/** A projection of one room state for one account. Rebuild it for each
 * command, even when the client already received a list of allowed actions. */
export class RoomAccess {
  readonly host: boolean;
  readonly seats: number[] = [];
  private readonly invited: number[] = [];
  private readonly activeSeats: readonly number[];
  readonly visible: boolean;

  constructor(readonly room: RoomSummary, private readonly user?: User) {
    this.host = room.owner.key === user?.key;
    if (user) {
      for (const [seat, slot] of room.slots.entries()) {
        if (slot.user?.key === user.key) this.seats.push(seat);
        if (slot.invitation?.key === user.key) this.invited.push(seat);
      }
    }
    this.visible = room.listed || this.host || !!this.seats.length || !!this.invited.length;
    this.activeSeats = this.seats.filter(seat => this.isActive(seat));
  }

  private isActive(seat: number): boolean {
    return this.room.mode === "playing" && !this.room.resigned?.includes(seat);
  }

  /** Consent belongs to accounts, even when one account controls several seats. */
  otherPlayers(): User[] {
    const players = new Map<string, User>();
    for (const [seat, { user }] of this.room.slots.entries()) {
      if (user && user.key !== this.user?.key && this.isActive(seat)) players.set(user.key, user);
    }
    return [...players.values()];
  }

  get request(): MatchStatus["request"] {
    const { mode, rewind, draw } = this.room;
    if (mode === "waiting" && this.invited.length) return "invitation";
    if (!this.activeSeats.length) return null;
    if (rewind) return rewind.remaining.some(voter => voter.key === this.user?.key) ? "rewind" : null;
    return draw && draw.requester.key !== this.user?.key ? "draw" : null;
  }

  get canAct(): boolean {
    return this.activeSeats.length > 0 && !this.room.rewind;
  }

  get yourTurn(): boolean {
    const { actor } = this.room;
    return this.canAct && actor !== null && this.activeSeats.includes(actor);
  }

  /** Directory rows and the open board publish exactly the same notices. */
  status(id: string, following: boolean): MatchStatus {
    const { mode, sequence, slots, ply } = this.room;
    const request = this.request;
    const tracked = following || this.host || !!this.seats.length || request === "invitation";
    const occupied = slots.filter(slot => slot.user || slot.engine).length;
    return { id, sequence, mode, tracked, following, request, occupied, yourTurn: this.yourTurn, ply };
  }

  actions(): MatchActions {
    const { slots, mode, listed, rewind, draw } = this.room;
    const waiting = mode === "waiting";
    const participant = this.seats.length > 0;
    const vacant = waiting ? slots.flatMap((slot, seat) => slot.user || slot.engine ? [] : [seat]) : [];
    const open = this.host || (listed && !participant && !this.invited.length)
      ? vacant.filter(seat => !slots[seat].invitation) : [];
    const live = this.canAct;
    const publicRoom = !!this.user && listed && mode !== "cancelled";
    return {
      join: this.user ? open : [],
      signInToJoin: this.user ? [] : open,
      invite: this.host ? vacant : [],
      release: this.host ? vacant.filter(seat => slots[seat].invitation) : [],
      invitation: this.request === "invitation" ? this.invited : [],
      leave: waiting && participant,
      close: waiting && this.host,
      resign: live ? this.activeSeats : [],
      rewind: live,
      withdrawRewind: !!rewind && rewind.requester.key === this.user?.key,
      offerDraw: live && !!this.room.allowDraw && !draw,
      withdrawDraw: live && !!draw && draw.requester.key === this.user?.key,
      vary: mode === "finished" && participant,
      follow: publicRoom && !this.host && !participant,
      unfollow: publicRoom,
      chat: this.visible && !!this.user,
    };
  }
}
