import { effectiveEngine, sameEngine } from "../ai/settings.js";
import type { EngineOptions, EngineSettings } from "../ai/types.js";
import type { SearchRequest } from "../ai/protocol.js";
import type { Move } from "../core/move.js";
import type { RandomIndex } from "../core/chance.js";
import { currentRoot } from "../match/engine.js";
import type { MatchStatus } from "../match/protocol.js";
import type { Decision, MatchSession } from "../match/session.js";
import type { User } from "./accounts.js";
import { HttpError } from "./errors.js";
import { RoomAccess } from "./room-access.js";
import type { RoomRecords } from "./room-records.js";
import type { PendingDraw, PendingRewind, RoomData, RoomSetup, RoomSummary, Slot } from "./room-state.js";

/** A room owns online state changes. Persistence and notifications surround
 * one complete operation, including seat assignment, offers and clocks. */
export class Room {
  private readonly slots: Slot[];
  private readonly owner: User;
  private readonly listed: boolean;
  private readonly randomizeSeats: boolean;
  sequence = 0;
  private rewind: PendingRewind | null = null;
  private draw: PendingDraw | null = null;
  private cancelled = false;

  constructor(readonly id: string, readonly session: MatchSession, data: RoomSetup | RoomData,
    readonly records: RoomRecords, readonly engines: EngineOptions, readonly now: () => number,
    private readonly random: RandomIndex) {
    this.slots = [...data.slots];
    this.owner = data.owner;
    this.listed = data.listed;
    this.randomizeSeats = data.randomizeSeats ?? false;
    if ("sequence" in data) {
      this.sequence = data.sequence;
      this.rewind = data.rewind;
      this.draw = data.draw;
      this.cancelled = data.cancelled ?? false;
    } else {
      this.startIfReady();
    }
  }

  summary(): RoomSummary {
    const mode = this.mode;
    const { actor, ply, resigned } = this.session.game.summary(this.session.head);
    return {
      owner: this.owner, listed: this.listed, slots: this.slots, sequence: this.sequence,
      mode, actor, ply, rewind: this.rewind,
      ...(resigned.length > 0 && { resigned }),
      draw: mode === "playing" ? this.draw : null,
      ...(this.randomizeSeats && { randomizeSeats: true }),
      ...(this.session.game.info.allowAgreedDraw && { allowDraw: true }),
      ...(this.cancelled && { cancelled: true }),
    };
  }

  access(user?: User) { return new RoomAccess(this.summary(), user); }

  private checkRevision(revision: number) {
    if (revision !== this.session.revision) throw new HttpError(409, "The game changed. Review its current position.");
  }

  participants(): Set<string> {
    const keys = new Set([this.owner.key]);
    for (const slot of this.slots) {
      if (slot.user) keys.add(slot.user.key);
      if (slot.invitation) keys.add(slot.invitation.key);
    }
    return keys;
  }

  private startIfReady(): void {
    if (this.mode !== "playing") return;
    if (this.randomizeSeats) {
      for (let i = this.slots.length - 1; i > 0; i--) {
        const other = this.random(i + 1);
        [this.slots[i], this.slots[other]] = [this.slots[other], this.slots[i]];
      }
    }
    this.session.startClock(this.now());
  }

  private assign(seats: readonly number[], slot: Slot): void {
    for (const seat of seats) this.slots[seat] = slot;
    this.session.invalidate(this.session.revision);
    if (slot.user) this.startIfReady();
  }

  join(user: User, seat: number): void {
    const viewer = this.access(user);
    if (!viewer.visible) throw new HttpError(404, "Match not found.");
    // A retry after the last seat triggered a shuffle may name a different seat.
    if (viewer.seats.includes(seat)) return;
    if (this.randomizeSeats && this.slots[seat] && viewer.seats.length && viewer.room.mode === "playing") return;
    if (!viewer.actions().join.includes(seat)) throw new HttpError(409, "That seat is unavailable.");
    this.assign([seat], { user, invitation: null });
  }

  answerInvitation(user: User, revision: number, accept: boolean): void {
    this.checkRevision(revision);
    const seats = this.access(user).actions().invitation;
    if (!seats.length) throw new HttpError(409, "This invitation is no longer available.");
    this.assign(seats, { user: accept ? user : null, invitation: null });
  }

  leave(user: User): void {
    const viewer = this.access(user);
    if (!viewer.seats.length) throw new HttpError(403, "A player seat is required.");
    if (!viewer.actions().leave) throw new HttpError(409, "Leave seats before the match begins.");
    this.assign(viewer.seats, { user: null, invitation: null });
  }

  close(user: User): void {
    const viewer = this.access(user);
    if (!viewer.host) throw new HttpError(403, "Only the host can close a waiting room.");
    if (this.cancelled) return;
    if (!viewer.actions().close) throw new HttpError(409, "Close a waiting room before the match begins.");
    this.cancelled = true;
    this.session.invalidate(this.session.revision);
  }

  setInvitation(user: User, seat: number, lookup: (() => User) | null): void {
    const viewer = this.access(user);
    if (!viewer.host) throw new HttpError(403, "Only the host can manage invitations.");
    const allowed = viewer.actions();
    if (!(lookup ? allowed.invite : allowed.release).includes(seat)) throw new HttpError(409, "That invitation is unavailable.");
    const target = lookup?.() ?? null;
    if (target?.key === user.key) throw new HttpError(409, "Choose yourself directly instead of inviting your own account.");
    this.assign([seat], { user: null, invitation: target });
  }

  chat(user: User, value: unknown): void {
    if (!this.access(user).actions().chat) throw new HttpError(404, "Match not found.");
    this.records.append(user, value, this.now());
  }

  follow(user: User, value: boolean): boolean {
    const allowed = this.access(user).actions();
    if (!(value ? allowed.follow : allowed.unfollow)) throw new HttpError(404, "Match not found.");
    return this.records.follow(user, value);
  }

  // Recheck the whole search root. No account endpoint can submit for a bot.
  playEngine({ root, settings }: SearchRequest, move: Move, playedWith: EngineSettings): void {
    const active = this.activeEngine;
    if (!active || !sameEngine(active, settings) || !currentRoot(root, this.id, this.session)) {
      throw new HttpError(409, "The AI turn has changed.");
    }
    const result = this.submit(root.revision, move);
    const slot = this.slots[root.actor];
    if (result.kind === "move" && slot.engine && !sameEngine(slot.engine, playedWith)) {
      const turn = { revision: root.revision, node: result.node, settings: playedWith };
      this.slots[root.actor] = { ...slot, fallbacks: [...slot.fallbacks ?? [], turn] };
    }
  }

  expireClock(now: number): boolean {
    if (!this.session.expireClock(now)) return false;
    this.draw = null;
    return true;
  }

  private submit(revision: number, decision: Decision, user?: User) {
    const result = this.session.submit(revision, decision, this.now());
    if (result.kind === "timeout" || this.draw?.requester.key !== user?.key) this.draw = null;
    return result;
  }

  private player(user: User, revision: number) {
    const viewer = this.access(user);
    if (!viewer.seats.length) throw new HttpError(403, "A player seat is required.");
    this.checkRevision(revision);
    return viewer;
  }

  private livePlayer(user: User, revision: number) {
    const viewer = this.player(user, revision);
    if (viewer.canAct) return viewer;
    if (viewer.room.mode !== "playing") throw new HttpError(409, "This match is not in play.");
    if (this.rewind) throw new HttpError(409, "A rewind vote is pending.");
    throw new HttpError(403, "All your seats have resigned.");
  }

  play(user: User, revision: number, decision: Decision): number {
    const viewer = this.livePlayer(user, revision);
    if (!viewer.yourTurn) throw new HttpError(403, "It is another player's turn.");
    return ruleAction(() => this.submit(revision, decision, user)).node;
  }

  resign(user: User, revision: number, seat: number): number {
    const allowed = this.livePlayer(user, revision).actions();
    if (!allowed.resign.includes(seat)) throw new HttpError(403, "You cannot resign that seat.");
    return ruleAction(() => this.session.resign(revision, seat, this.now()));
  }

  vary(user: User, revision: number, parent: number, decision: Decision): number {
    const allowed = this.player(user, revision).actions();
    if (!allowed.vary) throw new HttpError(409, "Variations are available after the online game ends.");
    return ruleAction(() => this.session.variation(parent, decision));
  }

  offerDraw(user: User, revision: number): number | undefined {
    const viewer = this.livePlayer(user, revision);
    if (this.draw) throw new HttpError(409, "A draw offer is already pending.");
    if (!viewer.actions().offerDraw) throw new HttpError(400, "A draw by agreement is unavailable.");
    if (!viewer.otherPlayers().length) return ruleAction(() => this.session.agreeDraw(revision, this.now()));
    if (this.expireClock(this.now())) return this.session.head;
    // An offer can be replaced without invalidating the active move draft.
    this.draw = { requester: user, proposal: this.sequence };
  }

  respondToDraw(user: User, revision: number, proposal: number, response: "accept" | "decline" | "withdraw"): number | undefined {
    const viewer = this.livePlayer(user, revision);
    const allowed = response === "withdraw" ? viewer.actions().withdrawDraw : viewer.request === "draw";
    if (!allowed) throw new HttpError(403, "No matching draw offer.");
    if (this.draw?.proposal !== proposal) throw new HttpError(409, "The draw offer changed.");
    this.draw = null;
    if (response === "accept") return ruleAction(() => this.session.agreeDraw(revision, this.now()));
    return this.expireClock(this.now()) ? this.session.head : undefined;
  }

  requestRewind(user: User, revision: number, position?: number): number | undefined {
    const viewer = this.livePlayer(user, revision);
    if (!viewer.actions().rewind) throw new HttpError(403, "You cannot request a rewind.");
    const { session } = this;
    const target = position ?? session.game.beforeLastMove(session.head, viewer.seats);
    if (target === null) throw new HttpError(400, "You have no previous move on this line.");
    if (!session.game.canRewind(session.head, target)) throw new HttpError(400, "Choose an earlier playable position on the live line.");
    const remaining = viewer.otherPlayers();
    const now = this.now();
    this.draw = null;
    if (!remaining.length) return ruleAction(() => session.rewind(revision, target, now));
    if (this.expireClock(now)) return session.head;
    session.pauseClock(now);
    session.invalidate(revision);
    this.rewind = { proposal: session.revision, target, requester: user, remaining };
  }

  vote(user: User, revision: number, proposal: number, accept: boolean): number | undefined {
    const { session, rewind: pending } = this;
    const viewer = this.access(user);
    if (!viewer.seats.length) throw new HttpError(403, "A player seat is required.");
    // Several votes can arrive with the revision at which this request opened.
    if (pending?.proposal !== proposal || revision < proposal || revision > session.revision) {
      throw new HttpError(409, "The rewind request changed.");
    }
    if (viewer.request !== "rewind" && (accept || !viewer.actions().withdrawRewind)) {
      throw new HttpError(403, "You do not have an outstanding rewind vote.");
    }
    if (accept && pending.remaining.length > 1) {
      this.rewind = { ...pending, remaining: pending.remaining.filter(voter => voter.key !== user.key) };
      session.invalidate(session.revision);
      return;
    }
    const now = this.now();
    const node = accept ? ruleAction(() => session.rewind(session.revision, pending.target, now)) : undefined;
    if (!accept) session.invalidate(session.revision);
    this.rewind = null;
    session.startClock(now);
    return node;
  }

  private get mode(): MatchStatus["mode"] {
    if (this.cancelled) return "cancelled";
    if (this.slots.some(slot => !slot.user && !slot.engine)) return "waiting";
    return this.session.game.summary(this.session.head).result ? "finished" : "playing";
  }

  get activeEngine() {
    if (this.rewind || this.mode !== "playing") return;
    const seat = this.session.game.actor(this.session.head);
    const engine = seat === null ? undefined : this.slots[seat]?.engine;
    return engine && effectiveEngine(engine, this.engines);
  }
}

function ruleAction<T>(action: () => T): T {
  try { return action(); } catch (error) {
    if (error instanceof HttpError) throw error;
    throw new HttpError(400, (error as Error).message);
  }
}
