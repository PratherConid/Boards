import { supports } from "../ai/evaluators.js";
import type { AvailableEvaluator, EngineSettings, EngineStatus } from "../ai/types.js";
import type { SearchRequest } from "../ai/protocol.js";
import type { MatchCursor, MatchListing, MatchStatus, OnlineMatchPatch, OnlineMatchView } from "../match/protocol.js";
import type { RandomIndex } from "../core/chance.js";
import type { MatchSession } from "../match/session.js";
import type { User } from "./accounts.js";
import type { RoomRecords } from "./room-records.js";
import { HttpError } from "./errors.js";

export interface Slot {
  readonly engine?: EngineSettings;
  fallbacks?: readonly { revision: number; node: number; evaluator: string }[];
  user: User | null;
  invitation: User | null;
}

export interface PendingRewind {
  proposal: number;
  target: number;
  requester: User;
  remaining: User[];
}

interface PendingDraw {
  readonly proposal: number;
  readonly requester: User;
}

export interface RoomData {
  readonly sequence: number;
  readonly owner: User;
  readonly listed: boolean;
  readonly randomizeSeats?: boolean;
  readonly slots: Slot[];
  readonly rewind: PendingRewind | null;
  readonly draw: PendingDraw | null;
  readonly cancelled?: boolean;
}

export interface RoomSummary extends RoomData {
  readonly mode: MatchStatus["mode"];
  readonly actor: number | null;
  readonly ply: number;
}

/** Both persisted directory rows and live rooms answer the same question for the viewer. */
export function matchStatus(id: string, room: RoomSummary, user: User | undefined, following: boolean): MatchStatus {
  const { mode, sequence, slots, rewind, draw, actor, ply } = room;
  const seated = !!user && slots.some(slot => slot.user?.key === user.key);
  const invited = mode === "waiting" && !!user && slots.some(slot => slot.invitation?.key === user.key);
  const tracked = following || seated || invited || room.owner.key === user?.key;
  let request: MatchStatus["request"] = null;
  if (invited) request = "invitation";
  else if (mode === "playing" && seated) {
    if (rewind?.remaining.some(voter => voter.key === user?.key)) request = "rewind";
    else if (!rewind && draw && draw.requester.key !== user?.key) request = "draw";
  }
  const occupied = slots.filter(slot => slot.user || slot.engine).length;
  const yourTurn = mode === "playing" && !rewind && actor !== null && !!user && slots[actor]?.user?.key === user.key;
  return { id, sequence, mode, tracked, following, request, occupied, yourTurn, ply };
}

export class Room {
  readonly slots: Slot[];
  readonly owner: User;
  readonly listed: boolean;
  readonly randomizeSeats: boolean;
  sequence: number;
  rewind: PendingRewind | null;
  draw: PendingDraw | null;
  cancelled: boolean;

  constructor(readonly id: string, readonly session: MatchSession, data: RoomData,
    readonly records: RoomRecords, private readonly evaluators: readonly AvailableEvaluator[], private readonly now: () => number) {
    this.slots = data.slots.map(slot => ({ ...slot }));
    this.owner = data.owner;
    this.listed = data.listed;
    this.randomizeSeats = data.randomizeSeats ?? false;
    this.sequence = data.sequence;
    this.rewind = data.rewind && { ...data.rewind, remaining: [...data.rewind.remaining] };
    this.draw = data.draw;
    this.cancelled = data.cancelled ?? false;
  }

  serialize(): RoomSummary {
    const mode = this.mode;
    const { actor, ply } = this.session.game.view(this.session.head);
    return {
      actor, ply, sequence: this.sequence, slots: this.slots, rewind: this.rewind,
      owner: this.owner, listed: this.listed, mode,
      draw: mode === "playing" ? this.draw : null,
      ...(this.randomizeSeats && { randomizeSeats: true }),
      ...(this.cancelled && { cancelled: true }),
    };
  }

  seatsOf(user: User | undefined): number[] {
    return user ? this.slots.flatMap((slot, seat) => slot.user?.key === user.key ? [seat] : []) : [];
  }

  participants(): Set<string> {
    const keys = new Set([this.owner.key]);
    for (const slot of this.slots) {
      if (slot.user) keys.add(slot.user.key);
      if (slot.invitation) keys.add(slot.invitation.key);
    }
    return keys;
  }

  startIfReady(random: RandomIndex): void {
    if (this.mode !== "playing") return;
    this.session.startClock(this.now());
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
    return this.listed || this.seatsOf(user).length > 0 || this.invited(user) || this.owner.key === user?.key;
  }

  get mode(): MatchListing["mode"] {
    if (this.cancelled) return "cancelled";
    if (this.slots.some(slot => !slot.user && !slot.engine)) return "waiting";
    return this.session.game.view(this.session.head).result ? "finished" : "playing";
  }

  // An operator can remove a checkpoint between server starts. Keep the
  // saved preference and report the same effective settings that will play.
  private effectiveEngine(engine?: EngineSettings): EngineSettings | undefined {
    if (!engine || supports(this.evaluators, engine)) return engine;
    return { evaluator: this.evaluators[0].id, visits: engine.visits, temperature: engine.temperature };
  }

  private engineStatus(slot: Slot, finished: boolean): EngineStatus | undefined {
    const engine = slot.engine;
    if (!engine) return;
    const active = finished ? engine : this.effectiveEngine(engine)!;
    if (engine !== active) return { ...active, fallbackFor: engine };
    return slot.fallbacks ? { ...active, fallbackTurns: slot.fallbacks.length } : active;
  }

  recordEngineMove({ root, settings }: Pick<SearchRequest, "root" | "settings">) {
    const slot = this.slots[root.actor];
    if (slot.engine?.evaluator === settings.evaluator && slot.engine.checkpointId === settings.checkpointId) return;
    const turn = { revision: root.revision, node: this.session.head, evaluator: settings.evaluator };
    slot.fallbacks = [...slot.fallbacks ?? [], turn];
  }

  get activeEngine() {
    if (this.rewind || this.mode !== "playing") return;
    const seat = this.session.game.actor(this.session.head);
    return seat === null ? undefined : this.effectiveEngine(this.slots[seat]?.engine);
  }

  private header(user: User | undefined): Omit<OnlineMatchView, "game" | "chat"> {
    if (!this.mayView(user)) throw new HttpError(404, "Match not found.");
    const status = matchStatus(this.id, this.serialize(), user, this.records.follows(user));
    const { mode } = status;
    const viewerSeats = this.seatsOf(user);
    const unresolved = this.randomizeSeats && (mode === "waiting" || mode === "cancelled");
    return {
      ...status,
      owner: this.owner.name, listed: this.listed, revision: this.session.revision,
      randomizeSeats: this.randomizeSeats,
      serverTime: this.now(),
      viewerSeats, chatVersion: this.records.chatVersion,
      previousMoveTarget: mode === "playing" && viewerSeats.length
        ? this.session.game.beforeLastMove(this.session.head, viewerSeats) : null,
      seats: this.slots.map((slot, seat) => ({
        label: unresolved ? `Player ${seat + 1}` : this.session.game.info.seats[seat],
        user: slot.user?.name ?? null,
        ...(slot.engine && { engine: this.engineStatus(slot, mode === "finished") }),
        reserved: mode === "waiting" && slot.invitation !== null,
        invited: mode === "waiting" && (user?.key === slot.invitation?.key || user?.key === this.owner.key)
          ? slot.invitation?.name ?? null : null,
      })),
      rewind: this.rewind && {
        proposal: this.rewind.proposal, target: this.rewind.target, requestedBy: this.rewind.requester.name,
        waitingFor: this.rewind.remaining.map(participant => participant.name),
      },
      draw: mode === "playing" && this.draw ? { offeredBy: this.draw.requester.name, proposal: this.draw.proposal } : null,
    };
  }

  view(user: User | undefined): OnlineMatchView {
    const header = this.header(user);
    return { ...header, game: this.session.snapshot(), chat: this.records.messages(header.chatVersion) };
  }

  stream(user: User | undefined, cursor?: MatchCursor): OnlineMatchView | OnlineMatchPatch {
    if (!cursor || cursor.after >= this.session.game.size || (cursor.chatVersion ?? 0) > this.records.chatVersion) return this.view(user);
    const { after, chatVersion } = cursor;
    const header = this.header(user);
    const { title: _title, config: _config, ...record } = this.session.header();
    return { ...header, kind: "tree-patch", game: { ...record, start: after, nodes: this.session.game.eventsAfter(after) },
      ...(header.chatVersion !== chatVersion && { chat: this.records.messages(header.chatVersion, chatVersion) }) };
  }

  requireSeats(user: User): number[] {
    const seats = this.seatsOf(user);
    if (!seats.length) throw new HttpError(403, "A player seat is required.");
    return seats;
  }

  checkRevision(revision: number) {
    if (revision !== this.session.revision) throw new HttpError(409, "The game changed. Review its current position.");
  }
}
