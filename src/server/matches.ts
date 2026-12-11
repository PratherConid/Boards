import { randomBytes } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { uniformIndex, type RandomIndex } from "../core/chance.js";
import type { GameConfig } from "../games/catalog.js";
import type { TimeControl } from "../match/clock.js";
import type { MatchUpdate, OnlineMatchPatch, OnlineMatchView } from "../match/protocol.js";
import { MatchSession } from "../match/session.js";
import type { User } from "./accounts.js";
import { transaction } from "./database.js";
import { asObject, HttpError, nonnegativeInteger, requiredString } from "./errors.js";
import { applyMatchMutation } from "./match-mutation.js";
import { MatchStore } from "./match-store.js";
import { Room } from "./room.js";

function newSession(title: string, input: unknown, clock: unknown): MatchSession {
  const config = asObject(input);
  if (config.game === "quantum-go") throw new HttpError(400, "Quantum Go is available in local games.");
  if (config.game === "go") {
    const rules = asObject(config.rules);
    const board = asObject(rules.board);
    if (!Array.isArray(board.vertices) || board.vertices.length > 4096 || !Array.isArray(board.edges) || board.edges.length > 32768
        || !Array.isArray(rules.seats) || rules.seats.length > 12
        || !Array.isArray(rules.stones) || rules.stones.length > 16
        || !Array.isArray(rules.turns) || rules.turns.length > 128) {
      throw new HttpError(400, "This Go board or rules configuration exceeds the online limits.");
    }
  }
  if (config.game === "dots" && config.board !== undefined) {
    const board = asObject(config.board);
    if (!Array.isArray(board.vertices) || board.vertices.length > 4096 || !Array.isArray(board.edges) || board.edges.length > 32768
        || !Array.isArray(config.faces) || config.faces.length > 4096) {
      throw new HttpError(400, "This custom board exceeds the online limits.");
    }
  }
  try {
    const timer = clock === undefined ? undefined : asObject(clock) as unknown as TimeControl;
    return new MatchSession(config as unknown as GameConfig, title, undefined, timer);
  } catch (error) {
    throw new HttpError(400, (error as Error).message);
  }
}

export class Matches {
  private readonly store: MatchStore;

  constructor(private readonly db: DatabaseSync, private readonly now = Date.now, private readonly random: RandomIndex = uniformIndex) {
    this.store = new MatchStore(db, now);
  }

  expireClocks(): readonly string[] {
    const now = this.now();
    const changed: string[] = [];
    for (const id of this.store.due(now)) if (this.edit(id, room => room.session.expireClock(now))) changed.push(id);
    return changed;
  }

  private edit<T>(id: string, action: (room: Room) => T): T {
    try {
      return transaction(this.db, () => {
        const room = this.store.load(id);
        room.sequence++;
        const result = action(room);
        this.store.save(room);
        return result;
      });
    } catch (error) {
      this.store.invalidate(id);
      throw error;
    }
  }

  listing(user?: User) { return this.store.listing(user); }

  view(id: string, user?: User) { return this.store.load(id).view(user); }

  viewer(id: string) {
    const room = this.store.load(id);
    return (user?: User, after?: number, chatVersion?: number) => room.stream(user, after, chatVersion);
  }

  create(user: User, body: Record<string, unknown>) {
    const title = requiredString(body.title, 80, "game name").trim();
    const seat = body.seat === null ? null : nonnegativeInteger(body.seat, "seat");
    if (typeof body.listed !== "boolean") throw new HttpError(400, "Set whether the game is listed.");
    if (body.randomizeSeats !== undefined && typeof body.randomizeSeats !== "boolean") throw new HttpError(400, "Set how seats are assigned.");
    const session = newSession(title, body.config, body.clock);
    if (session.game.view(session.head).result) throw new HttpError(400, "Start online games from a playable position.");
    const slots = session.game.info.seats.map((_, index) => ({ user: index === seat ? user : null, invitation: null }));
    if (seat !== null && seat >= slots.length) throw new HttpError(400, "That seat is unavailable.");
    const id = randomBytes(7).toString("hex");
    const room = new Room(id, session, {
      sequence: 0, owner: user, listed: body.listed, randomizeSeats: body.randomizeSeats, slots, rewind: null, chat: [],
    }, this.now);
    transaction(this.db, () => this.store.save(room, true));
    return room.view(user);
  }

  join(id: string, user: User, seat: number) {
    return this.edit(id, room => {
      if (!room.mayView(user)) throw new HttpError(404, "Match not found.");
      const assigned = room.seat(user);
      if (assigned === seat || (assigned !== null && room.randomizeSeats)) return room.view(user);
      if (assigned !== null) throw new HttpError(409, "You already have a seat in this match.");
      const slot = room.slots[seat];
      if (room.mode !== "waiting" || !slot || slot.user || (slot.invitation && slot.invitation.key !== user.key)
          || (!room.listed && room.owner.key !== user.key && slot.invitation?.key !== user.key)) throw new HttpError(409, "That seat is unavailable.");
      room.slots[seat] = { user, invitation: null };
      if (room.slots.every(candidate => candidate.user)) {
        room.resolveSeats(this.random);
        room.session.startClock(this.now());
      }
      room.session.invalidate(room.session.revision);
      return room.view(user);
    });
  }

  leave(id: string, user: User) {
    return this.edit(id, room => {
      const seat = room.requireSeat(user);
      if (room.mode !== "waiting") throw new HttpError(409, "Leave a seat before the match begins.");
      room.slots[seat] = { user: null, invitation: null };
      room.session.invalidate(room.session.revision);
      return room.mayView(user) ? room.view(user) : { left: true };
    });
  }

  cancel(id: string, owner: User) {
    return this.edit(id, room => {
      if (room.owner.key !== owner.key) throw new HttpError(403, "Only the host can close a waiting room.");
      if (room.mode === "cancelled") return room.view(owner);
      if (room.mode !== "waiting") throw new HttpError(409, "Close a waiting room before the match begins.");
      room.cancelled = true;
      room.session.invalidate(room.session.revision);
      return room.view(owner);
    });
  }

  invite(id: string, owner: User, target: User, seat: number) {
    return this.edit(id, room => {
      if (room.owner.key !== owner.key) throw new HttpError(403, "Only the host can invite a player.");
      const slot = room.slots[seat];
      if (!slot || slot.user || room.seat(target) !== null || room.mode !== "waiting") {
        throw new HttpError(409, "That invitation is unavailable.");
      }
      for (const other of room.slots) if (other.invitation?.key === target.key) other.invitation = null;
      slot.invitation = target;
      room.session.invalidate(room.session.revision);
      return room.view(owner);
    });
  }

  uninvite(id: string, owner: User, seat: number) {
    return this.edit(id, room => {
      if (room.owner.key !== owner.key) throw new HttpError(403, "Only the host can release an invitation.");
      const slot = room.slots[seat];
      if (!slot?.invitation || slot.user || room.mode !== "waiting") throw new HttpError(409, "There is no invitation for that seat.");
      slot.invitation = null;
      room.session.invalidate(room.session.revision);
      return room.view(owner);
    });
  }

  decline(id: string, user: User) {
    return this.edit(id, room => {
      if (room.mode !== "waiting" || !room.invited(user)) throw new HttpError(403, "There is no invitation for this account.");
      for (const slot of room.slots) if (slot.invitation?.key === user.key) slot.invitation = null;
      room.session.invalidate(room.session.revision);
      return { declined: true };
    });
  }

  mutate(id: string, user: User, body: Record<string, unknown>, after?: number, chatVersion?: number): MatchUpdate<OnlineMatchView | OnlineMatchPatch> {
    const requestId = requiredString(body.requestId, 72, "request ID");
    const revision = nonnegativeInteger(body.revision, "revision");
    const fingerprint = JSON.stringify([revision, body.action]);
    return this.edit(id, room => {
      const previous = this.db.prepare(`
        SELECT fingerprint, node FROM match_requests WHERE match_id = ? AND actor = ? AND id = ?
      `).get(id, user.key, requestId) as { fingerprint: string; node: number | null } | undefined;
      if (previous) {
        if (previous.fingerprint !== fingerprint) throw new HttpError(409, "That request ID was used with different data.");
        return { match: room.stream(user, after, chatVersion), node: previous.node ?? undefined };
      }
      const node = applyMatchMutation(room, user, revision, body.action, this.now());
      this.db.prepare("INSERT INTO match_requests VALUES (?, ?, ?, ?, ?)").run(id, user.key, requestId, fingerprint, node ?? null);
      return { match: room.stream(user, after, chatVersion), node };
    });
  }

  chat(id: string, user: User, value: unknown, after?: number, chatVersion?: number) {
    const text = requiredString(value, 600, "message").trim();
    return this.edit(id, room => {
      if (!room.mayView(user)) throw new HttpError(404, "Match not found.");
      const now = Date.now();
      if (room.chat.filter(message => message.by === user.name && now - message.time < 10_000).length >= 6) {
        throw new HttpError(429, "Chat is busy. Wait a few seconds before sending another message.");
      }
      room.chat.push({ by: user.name, text, time: now });
      room.chat.splice(0, Math.max(0, room.chat.length - 100));
      room.chatVersion++;
      return room.stream(user, after, chatVersion);
    });
  }
}
