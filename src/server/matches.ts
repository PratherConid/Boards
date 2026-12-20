import { checkpointFor } from "../ai/evaluators.js";
import { isExternalEngine } from "../ai/external-settings.js";
import { engineOptions } from "../ai/options.js";
import type { ServerInfo } from "../ai/remote.js";
import { engineCheckpointId, externalFallback, sameEngine } from "../ai/settings.js";
import type { ModelLibrary } from "../ai/model-library.js";
import { randomBytes } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { currentRoot, requestSearch } from "../match/engine.js";
import type { SearchRequest } from "../ai/protocol.js";
import type { Move } from "../core/move.js";
import { uniformIndex, type RandomIndex } from "../core/chance.js";
import type { TimeControl } from "../match/clock.js";
import { matchIdBytes, maxMatchTitleLength, type ActivityChange, type MatchCursor, type MatchUpdate, type OnlineMatchPatch, type OnlineMatchView } from "../match/protocol.js";
import type { GameRequest } from "../games/catalog.js";
import { MatchSession } from "../match/session.js";
import { findAccount, type User } from "./accounts.js";
import { activityCard, Directory } from "./match-directory.js";
import { RoomRecords } from "./room-records.js";
import { inviteSeat, joinSeat, leaveSeats, planSeats } from "./seating.js";
import { transaction } from "./database.js";
import { asObject, HttpError, nonnegativeInteger, requiredString } from "./errors.js";
import { validateOnlineGame } from "./online-games.js";
import { applyMatchMutation } from "./match-mutation.js";
import { MatchStore } from "./match-store.js";
import { Room, type RoomData } from "./room.js";

function newSession(title: string, input: unknown, clock: unknown): MatchSession {
  validateOnlineGame(asObject(input));
  try {
    const timer = clock === undefined ? undefined : asObject(clock) as unknown as TimeControl;
    // Rust validates the request before the session exposes a game definition.
    return new MatchSession(input as GameRequest, title, undefined, timer);
  } catch (error) {
    throw new HttpError(400, (error as Error).message);
  }
}

export class Matches {
  private readonly store: MatchStore;
  readonly directory: Directory;
  onFollow?: (account: string, change: ActivityChange) => void;
  private readonly observers = new Set<(room: Room, audience: ReadonlySet<string>) => void>();

  onCommit(observer: (room: Room, audience: ReadonlySet<string>) => void) {
    this.observers.add(observer);
    return () => this.observers.delete(observer);
  }

  constructor(private readonly db: DatabaseSync, private readonly now = Date.now,
    private readonly random: RandomIndex = uniformIndex, private readonly models: ModelLibrary = new Map(),
    private readonly engines: ServerInfo["engines"] = {}) {
    this.store = new MatchStore(db, now);
    this.directory = new Directory(db);
  }

  private options(session: MatchSession) {
    const id = session.config.game;
    return engineOptions(session.game, this.models.get(id), this.engines[id] ?? {});
  }

  private room(id: string, session: MatchSession, data: RoomData) {
    return new Room(id, session, data, new RoomRecords(this.db, id), this.options(session), this.now);
  }

  private load(id: string) {
    const { session, data } = this.store.load(id);
    return this.room(id, session, data);
  }

  engineTurns() { return this.store.engineTurns(); }

  engineRequest(id: string) {
    const room = this.load(id);
    const settings = room.activeEngine;
    if (!settings) return;
    const request = requestSearch(id, room.session, room.session.head, settings, [], "play", this.now());
    const checkpoint = checkpointFor(this.models.get(request.config.game), engineCheckpointId(settings));
    const fallback = isExternalEngine(settings) ? externalFallback(room.session.game.info.evaluators, settings) : undefined;
    return { ...request, checkpoint, fallback };
  }

  // Deliberately separate from account mutations. No network endpoint can
  // request an engine turn, select a checkpoint or submit on a bot's behalf.
  playEngine(request: SearchRequest, move: Move, playedWith = request.settings) {
    const { root, settings } = request;
    this.edit(root.match, room => {
      const active = room.activeEngine;
      if (!active || !sameEngine(active, settings) || !currentRoot(root, room.id, room.session)) {
        throw new HttpError(409, "The AI turn has changed.");
      }
      const now = this.now();
      if (room.session.expireClock(now)) return;
      room.session.submit(root.revision, move, now);
      room.recordEngineMove({ root, settings: playedWith });
      room.draw = null;
    });
  }

  expireClocks(): readonly string[] {
    const now = this.now();
    const changed: string[] = [];
    for (const id of this.store.due(now)) {
      try {
        if (this.edit(id, room => room.session.expireClock(now))) changed.push(id);
      } catch (error) {
        console.error(`Failed to expire clock for match ${id}.`, error);
        try { this.store.deferDeadline(id, now); }
        catch (retryError) { console.error(retryError); }
      }
    }
    return changed;
  }

  private edit<T>(id: string, action: (room: Room) => T): T {
    let commit;
    try {
      commit = transaction(this.db, () => {
        const room = this.load(id);
        const audience = room.participants();
        room.sequence++;
        const result = action(room);
        this.store.save(room);
        for (const key of room.participants()) audience.add(key);
        for (const key of room.records.followers()) audience.add(key);
        return { room, audience, result };
      });
    } catch (error) {
      this.store.invalidate(id);
      throw error;
    }
    for (const observer of this.observers) observer(commit.room, commit.audience);
    return commit.result;
  }

  view(id: string, user?: User) { return this.load(id).view(user); }

  stream(id: string, user?: User, cursor?: MatchCursor) {
    return this.load(id).stream(user, cursor);
  }

  create(user: User, body: Record<string, unknown>) {
    const title = requiredString(body.title, maxMatchTitleLength, "game name").trim();
    if (typeof body.listed !== "boolean") throw new HttpError(400, "Set whether the game is listed.");
    if (body.randomizeSeats !== undefined && typeof body.randomizeSeats !== "boolean") throw new HttpError(400, "Set how seats are assigned.");
    const session = newSession(title, body.config, body.clock);
    if (session.game.summary(session.head).result) throw new HttpError(400, "Start online games from a playable position.");
    const slots = planSeats(body.seats, session.game.info, this.options(session), user, name => findAccount(this.db, name));
    const id = randomBytes(matchIdBytes).toString("hex");
    const room = this.room(id, session, {
      sequence: 0, owner: user, listed: body.listed, randomizeSeats: body.randomizeSeats, slots,
      rewind: null, draw: null,
    });
    room.startIfReady(this.random);
    transaction(this.db, () => this.store.save(room, true));
    for (const observer of this.observers) observer(room, room.participants());
    return room.view(user);
  }

  join(id: string, user: User, target: number | { revision: number }) {
    return this.edit(id, room => {
      // A withdrawn invitation must never turn into a public seat claim.
      if (typeof target !== "number") room.checkRevision(target.revision);
      const seat = typeof target === "number" ? target : room.slots.findIndex(slot => slot.invitation?.key === user.key);
      if (seat < 0) throw new HttpError(409, "This invitation is no longer available.");
      if (joinSeat(room, user, seat)) room.startIfReady(this.random);
      return room.view(user);
    });
  }

  leave(id: string, user: User) {
    return this.edit(id, room => {
      leaveSeats(room, user);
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

  invite(id: string, owner: User, name: unknown, seat: number) {
    return this.edit(id, room => {
      if (room.owner.key !== owner.key) throw new HttpError(403, "Only the host can invite a player.");
      inviteSeat(room, findAccount(this.db, name), seat);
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

  decline(id: string, user: User, revision: number) {
    return this.edit(id, room => {
      room.checkRevision(revision);
      if (room.mode !== "waiting" || !room.invited(user)) throw new HttpError(403, "There is no invitation for this account.");
      for (const slot of room.slots) if (slot.invitation?.key === user.key) slot.invitation = null;
      room.session.invalidate(room.session.revision);
      return room.mayView(user) ? room.view(user) : { left: true };
    });
  }

  mutate(id: string, user: User, body: Record<string, unknown>, cursor?: MatchCursor): MatchUpdate<OnlineMatchView | OnlineMatchPatch> {
    const requestId = requiredString(body.requestId, 72, "request ID");
    const revision = nonnegativeInteger(body.revision, "revision");
    const fingerprint = JSON.stringify([revision, body.action]);
    return this.edit(id, room => {
      const previous = this.db.prepare(`
        SELECT fingerprint, node FROM match_requests WHERE match_id = ? AND actor = ? AND id = ?
      `).get(id, user.key, requestId) as { fingerprint: string; node: number | null } | undefined;
      if (previous) {
        if (previous.fingerprint !== fingerprint) throw new HttpError(409, "That request ID was used with different data.");
        return { match: room.stream(user, cursor), node: previous.node ?? undefined };
      }
      const node = applyMatchMutation(room, user, revision, body.action, this.now());
      this.db.prepare("INSERT INTO match_requests VALUES (?, ?, ?, ?, ?)").run(id, user.key, requestId, fingerprint, node ?? null);
      return { match: room.stream(user, cursor), node };
    });
  }

  follow(id: string, user: User, value: unknown): ActivityChange {
    const room = this.load(id);
    if (!room.listed || room.cancelled) throw new HttpError(404, "Match not found.");
    if (typeof value !== "boolean") throw new HttpError(400, "Choose whether to follow this match.");
    // This is an account preference. It must not reorder the public lobby or notify other players.
    const changed = room.records.follow(user, value);
    const update = { id, match: activityCard(room, user) };
    if (changed) this.onFollow?.(user.key, update);
    return update;
  }

  earlierChat(id: string, user: User | undefined, through: number) {
    const room = this.load(id);
    if (!room.mayView(user)) throw new HttpError(404, "Match not found.");
    return room.records.messages(through);
  }

  chat(id: string, user: User, value: unknown, cursor?: MatchCursor) {
    return this.edit(id, room => {
      if (!room.mayView(user)) throw new HttpError(404, "Match not found.");
      room.records.append(user, value, this.now());
      return room.stream(user, cursor);
    });
  }
}
