import type { AvailableEvaluator } from "../ai/types.js";
import { availableAlgorithms, readEngine } from "../ai/settings.js";
import type { OpenGame } from "../games/catalog.js";
import type { User } from "./accounts.js";
import { asObject, HttpError } from "./errors.js";
import type { Room, Slot } from "./room.js";

export function planSeats(input: unknown, game: OpenGame["info"], evaluators: readonly AvailableEvaluator[],
  host: User, lookup: (name: unknown) => User): Slot[] {
  if (!Array.isArray(input) || input.length !== game.seats.length) throw new HttpError(400, "Choose an assignment for every seat.");
  const slots: Slot[] = input.map(entry => {
    if (entry === "open") return { user: null, invitation: null };
    if (entry === "host") return { user: host, invitation: null };
    const data = asObject(entry);
    if ("engine" in data) {
      if ("invite" in data) throw new HttpError(400, "Choose either a player or an AI.");
      try {
        const engine = readEngine(data.engine, "server", evaluators);
        if (!availableAlgorithms(game).includes(engine.algorithm)) throw new Error("This AI algorithm is unavailable for this game.");
        return { engine, user: null, invitation: null };
      } catch (error) {
        throw new HttpError(400, (error as Error).message);
      }
    }
    const invitation = lookup(data.invite);
    if (invitation.key === host.key) throw new HttpError(400, "Choose yourself directly instead of inviting your own account.");
    return { user: null, invitation };
  });
  if (slots.every(slot => slot.engine)) {
    throw new HttpError(400, "Reserve at least one online seat for a player. Use local play for AI-only games.");
  }
  return slots;
}

export function joinSeat(room: Room, user: User, seat: number): boolean {
  if (!room.mayView(user)) throw new HttpError(404, "Match not found.");
  const slot = room.slots[seat];
  const host = room.owner.key === user.key;
  const assigned = room.seatsOf(user);
  if (!slot || slot.engine) throw new HttpError(409, "That seat is unavailable.");
  // A retry after a shuffle can refer to a different player's seat.
  if (assigned.includes(seat) || (assigned.length && room.randomizeSeats && room.mode === "playing")) return false;
  if (room.mode !== "waiting" || slot.user) throw new HttpError(409, "That seat is unavailable.");
  if (slot.invitation?.key === user.key) {
    for (const reserved of room.slots) {
      if (reserved.invitation?.key !== user.key) continue;
      reserved.user = user;
      reserved.invitation = null;
    }
  } else {
    if (slot.invitation || (!host && (!room.listed || assigned.length || room.invited(user)))) {
      throw new HttpError(409, "That seat is unavailable.");
    }
    slot.user = user;
  }
  room.session.invalidate(room.session.revision);
  return true;
}

export function inviteSeat(room: Room, target: User, seat: number): void {
  const slot = room.slots[seat];
  if (!slot || slot.user || slot.engine || target.key === room.owner.key || room.mode !== "waiting") {
    throw new HttpError(409, "That invitation is unavailable.");
  }
  slot.invitation = target;
  room.session.invalidate(room.session.revision);
}

export function leaveSeats(room: Room, user: User): void {
  const seats = room.requireSeats(user);
  if (room.mode !== "waiting") throw new HttpError(409, "Leave seats before the match begins.");
  for (const seat of seats) room.slots[seat].user = null;
  room.session.invalidate(room.session.revision);
}
