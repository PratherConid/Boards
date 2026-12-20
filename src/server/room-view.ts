import { effectiveEngine } from "../ai/settings.js";
import type { EngineStatus } from "../ai/types.js";
import type { MatchCursor, OnlineMatchPatch, OnlineMatchView } from "../match/protocol.js";
import type { User } from "./accounts.js";
import { HttpError } from "./errors.js";
import type { Room } from "./room.js";
import type { Slot } from "./room-state.js";

function engineStatus(room: Room, slot: Slot, finished: boolean): EngineStatus | undefined {
  const engine = slot.engine;
  if (!engine) return;
  const active = finished ? engine : effectiveEngine(engine, room.engines);
  if (engine !== active) return { ...active, fallbackFor: engine };
  return slot.fallbacks ? { ...active, fallbackTurns: slot.fallbacks.length } : active;
}

function roomHeader(room: Room, user?: User): Omit<OnlineMatchView, "game" | "chat"> {
  const viewer = room.access(user);
  if (!viewer.visible) throw new HttpError(404, "Match not found.");
  const status = viewer.status(room.id, room.records.follows(user));
  const { mode, listed, owner, slots, rewind, draw, randomizeSeats = false } = viewer.room;
  const { seats: viewerSeats } = viewer;
  const actions = viewer.actions();
  const unresolved = randomizeSeats && (mode === "waiting" || mode === "cancelled");
  return {
    ...status,
    owner: owner.name, listed, revision: room.session.revision,
    randomizeSeats,
    serverTime: room.now(),
    viewerSeats, actions, chatVersion: room.records.chatVersion,
    previousMoveTarget: mode === "playing" && viewerSeats.length
      ? room.session.game.beforeLastMove(room.session.head, viewerSeats) : null,
    seats: slots.map((slot, seat) => ({
      label: unresolved ? `Player ${seat + 1}` : room.session.game.info.seats[seat],
      user: slot.user?.name ?? null,
      ...(slot.engine && { engine: engineStatus(room, slot, mode === "finished") }),
      reserved: mode === "waiting" && slot.invitation !== null,
      invited: mode === "waiting" && (viewer.host || actions.invitation.includes(seat))
        ? slot.invitation?.name ?? null : null,
    })),
    rewind: rewind && {
      proposal: rewind.proposal, target: rewind.target, requestedBy: rewind.requester.name,
      waitingFor: rewind.remaining.map(participant => participant.name),
    },
    draw: draw && { offeredBy: draw.requester.name, proposal: draw.proposal },
  };
}

/** Snapshots and patches always replace the complete viewer-specific header. */
export function roomView(room: Room, user?: User): OnlineMatchView;
export function roomView(room: Room, user: User | undefined, cursor?: MatchCursor): OnlineMatchView | OnlineMatchPatch;
export function roomView(room: Room, user?: User, cursor?: MatchCursor): OnlineMatchView | OnlineMatchPatch {
  const { session, records } = room;
  const header = roomHeader(room, user);
  if (!cursor || cursor.after >= session.game.size || (cursor.chatVersion ?? 0) > header.chatVersion) {
    return { ...header, game: session.snapshot(), chat: records.messages(header.chatVersion) };
  }
  const { after, chatVersion } = cursor;
  const { title: _title, config: _config, ...record } = session.header();
  return { ...header, kind: "tree-patch", game: { ...record, start: after, nodes: session.game.eventsAfter(after) },
    ...(header.chatVersion !== chatVersion && { chat: records.messages(header.chatVersion, chatVersion) }) };
}
