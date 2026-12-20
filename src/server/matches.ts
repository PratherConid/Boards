import { checkpointFor } from "../ai/evaluators.js";
import { isExternalEngine } from "../ai/external-settings.js";
import { engineOptions } from "../ai/options.js";
import type { ServerInfo } from "../ai/remote.js";
import { engineCheckpointId, externalFallback } from "../ai/settings.js";
import type { ModelLibrary } from "../ai/model-library.js";
import { randomBytes } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { requestSearch } from "../match/engine.js";
import type { SearchRequest } from "../ai/protocol.js";
import type { Move } from "../core/move.js";
import type { NodeIndex } from "../core/game-tree.js";
import { uniformIndex, type RandomIndex } from "../core/chance.js";
import type { MutationRequest } from "../match/mutation.js";
import {
  matchIdBytes, type ActivityChange, type MatchCursor, type MatchUpdate, type OnlineMatchPatch,
  type OnlineMatchView, type OnlineSetup,
} from "../match/protocol.js";
import { MatchSession } from "../match/session.js";
import { findAccount, type User } from "./accounts.js";
import { activityCard, Directory } from "./match-directory.js";
import { RoomRecords } from "./room-records.js";
import { planSeats } from "./seating.js";
import { HttpError } from "./errors.js";
import { validateOnlineGame } from "./online-games.js";
import { applyMatchMutation } from "./match-mutation.js";
import { MatchStore, type MatchRequest } from "./match-store.js";
import { Room } from "./room.js";
import type { RoomData, RoomSetup } from "./room-state.js";
import { roomView } from "./room-view.js";

function newSession({ config, title, clock }: OnlineSetup): MatchSession {
  validateOnlineGame(config);
  try {
    return new MatchSession(config, title, undefined, clock);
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
    this.store = new MatchStore(db, now, (id, session, data) => this.room(id, session, data));
    this.directory = new Directory(db);
  }

  private options(session: MatchSession) {
    const id = session.config.game;
    return engineOptions(session.game, this.models.get(id), this.engines[id] ?? {});
  }

  private room(id: string, session: MatchSession, data: RoomSetup | RoomData) {
    return new Room(id, session, data, new RoomRecords(this.db, id), this.options(session), this.now, this.random);
  }

  engineTurns() { return this.store.engineTurns(); }

  engineRequest(id: string) {
    const room = this.store.load(id);
    const settings = room.activeEngine;
    if (!settings) return;
    const request = requestSearch(id, room.session, room.session.head, settings, [], "play", this.now());
    const checkpoint = checkpointFor(this.models.get(request.config.game), engineCheckpointId(settings));
    const fallback = isExternalEngine(settings) ? externalFallback(room.session.game.info.evaluators, settings) : undefined;
    return { ...request, checkpoint, fallback };
  }

  playEngine(request: SearchRequest, move: Move, playedWith = request.settings) {
    this.edit(request.root.match, room => room.playEngine(request, move, playedWith));
  }

  expireClocks(): readonly string[] {
    const now = this.now();
    const changed: string[] = [];
    for (const id of this.store.due(now)) {
      try {
        const { node } = this.edit(id, room => room.expireClock(now) ? room.session.head : undefined);
        if (node !== undefined) changed.push(id);
      } catch (error) {
        console.error(`Failed to expire clock for match ${id}.`, error);
        try { this.store.deferDeadline(id, now); }
        catch (retryError) { console.error(retryError); }
      }
    }
    return changed;
  }

  private publish(room: Room, previousParticipants?: ReadonlySet<string>) {
    const audience = room.participants();
    if (previousParticipants) {
      for (const key of previousParticipants) audience.add(key);
      for (const key of room.records.followers()) audience.add(key);
    }
    for (const observer of this.observers) observer(room, audience);
  }

  private edit(id: string, apply: (room: Room) => NodeIndex | void, request?: MatchRequest) {
    const commit = this.store.edit(id, apply, request);
    if (commit.applied) this.publish(commit.room, commit.previousParticipants);
    return commit;
  }

  view(id: string, user?: User) { return roomView(this.store.load(id), user); }

  stream(id: string, user?: User, cursor?: MatchCursor) {
    return roomView(this.store.load(id), user, cursor);
  }

  create(user: User, body: OnlineSetup) {
    const session = newSession(body);
    if (session.game.summary(session.head).result) throw new HttpError(400, "Start online games from a playable position.");
    const slots = planSeats(body.seats, session.game.info, this.options(session), user, name => findAccount(this.db, name));
    const id = randomBytes(matchIdBytes).toString("hex");
    const room = this.room(id, session, {
      owner: user, listed: body.listed, randomizeSeats: body.randomizeSeats, slots,
    });
    this.store.create(room);
    this.publish(room);
    return roomView(room, user);
  }

  join(id: string, user: User, seat: number) {
    const { room } = this.edit(id, room => room.join(user, seat));
    return roomView(room, user);
  }

  accept(id: string, user: User, revision: number) {
    const { room } = this.edit(id, room => room.answerInvitation(user, revision, true));
    return roomView(room, user);
  }

  decline(id: string, user: User, revision: number) {
    const { room } = this.edit(id, room => room.answerInvitation(user, revision, false));
    return room.access(user).visible ? roomView(room, user) : { left: true as const };
  }

  leave(id: string, user: User) {
    const { room } = this.edit(id, room => room.leave(user));
    return room.access(user).visible ? roomView(room, user) : { left: true as const };
  }

  cancel(id: string, owner: User) {
    const { room } = this.edit(id, room => room.close(owner));
    return roomView(room, owner);
  }

  invite(id: string, owner: User, name: string, seat: number) {
    const { room } = this.edit(id, room => room.setInvitation(owner, seat, () => findAccount(this.db, name)));
    return roomView(room, owner);
  }

  uninvite(id: string, owner: User, seat: number) {
    const { room } = this.edit(id, room => room.setInvitation(owner, seat, null));
    return roomView(room, owner);
  }

  mutate(id: string, user: User, body: MutationRequest, cursor?: MatchCursor): MatchUpdate<OnlineMatchView | OnlineMatchPatch> {
    const { room, node } = this.edit(id, room => applyMatchMutation(room, user, body.revision, body.action),
      { ...body, actor: user.key });
    return { match: roomView(room, user, cursor), node };
  }

  follow(id: string, user: User, value: boolean): ActivityChange {
    const room = this.store.load(id);
    // This is an account preference. It must not reorder the public lobby or notify other players.
    const changed = room.follow(user, value);
    const update = { id, match: activityCard(room, user) };
    if (changed) this.onFollow?.(user.key, update);
    return update;
  }

  earlierChat(id: string, user: User | undefined, through: number) {
    const room = this.store.load(id);
    if (!room.access(user).visible) throw new HttpError(404, "Match not found.");
    return room.records.messages(through);
  }

  chat(id: string, user: User, value: string, cursor?: MatchCursor) {
    const { room } = this.edit(id, room => room.chat(user, value));
    return roomView(room, user, cursor);
  }
}
