import type { Decision } from "../match/session.js";
import type { User } from "./accounts.js";
import { asObject, HttpError, nonnegativeInteger } from "./errors.js";
import type { Room } from "./room.js";

export function applyMatchMutation(room: Room, actor: User, revision: number, input: unknown, now: number): number | undefined {
  const mutation = asObject(input);
  const seats = room.requireSeats(actor);
  const session = room.session;
  if (mutation.kind === "vote") {
    const proposal = nonnegativeInteger(mutation.proposal, "rewind proposal");
    if (room.rewind?.proposal !== proposal || revision > session.revision) throw new HttpError(409, "The rewind request changed.");
  } else room.checkRevision(revision);
  if (session.expireClock(now)) return session.head;

  if (mutation.kind === "variation") {
    if (room.mode !== "finished") throw new HttpError(409, "Variations are available after the online game ends.");
    return ruleAction(() => session.variation(nonnegativeInteger(mutation.parent, "parent node"), mutation.decision as Decision));
  }
  if (room.mode !== "playing") throw new HttpError(409, "This match is not in play.");
  if (mutation.kind === "vote") {
    if (typeof mutation.accept !== "boolean") throw new HttpError(400, "Supply a vote.");
    return vote(room, actor, session.revision, mutation.accept, now);
  }
  if (room.rewind) throw new HttpError(409, "A rewind vote is pending.");
  const position = session.game.view(session.head);
  const active = seats.filter(seat => !position.resigned?.includes(seat));
  if (!active.length) throw new HttpError(403, "All your seats have resigned.");

  switch (mutation.kind) {
    case "play":
      if (position.actor === null || !active.includes(position.actor)) throw new HttpError(403, "It is another player's turn.");
      return ruleAction(() => {
        const node = session.submit(revision, mutation.decision as Decision, now);
        if (room.draw && room.draw.requester.key !== actor.key) room.draw = null;
        return node;
      });
    case "resign": {
      const seat = nonnegativeInteger(mutation.seat, "seat");
      if (!active.includes(seat)) throw new HttpError(403, "You cannot resign that seat.");
      return ruleAction(() => session.resign(revision, seat, now));
    }
    case "rewind": {
      const target = mutation.target === undefined ? session.game.beforeLastMove(session.head, seats)
        : nonnegativeInteger(mutation.target, "rewind position");
      if (target === null) throw new HttpError(400, "You have no previous move on this line.");
      return requestRewind(room, actor, revision, target, now);
    }
    case "offer-draw":
      if (!session.game.info.allowAgreedDraw) throw new HttpError(400, "A draw by agreement is unavailable.");
      if (room.slots.every(slot => slot.engine || slot.user?.key === actor.key)) return ruleAction(() => session.agreeDraw(revision, now));
      if (room.draw) throw new HttpError(409, "A draw offer is already pending.");
      // Offering a draw does not invalidate a move draft. The offer itself needs
      // an identity because it can be withdrawn and replaced at the same position.
      room.draw = { requester: actor, proposal: room.sequence };
      return undefined;
    case "cancel-draw":
      if (room.draw?.requester.key !== actor.key) throw new HttpError(403, "You have no draw offer to withdraw.");
      if (room.draw.proposal !== mutation.proposal) throw new HttpError(409, "The draw offer changed.");
      room.draw = null;
      return undefined;
    case "answer-draw": {
      if (!room.draw || room.draw.requester.key === actor.key) throw new HttpError(403, "You have no draw offer to answer.");
      if (room.draw.proposal !== mutation.proposal) throw new HttpError(409, "The draw offer changed.");
      if (typeof mutation.accept !== "boolean") throw new HttpError(400, "Choose whether to accept the draw.");
      const node = mutation.accept ? ruleAction(() => session.agreeDraw(revision, now)) : undefined;
      room.draw = null;
      return node;
    }
    default:
      throw new HttpError(400, "Unknown match action.");
  }
}

function ruleAction<T>(action: () => T): T {
  try { return action(); } catch (error) {
    if (error instanceof HttpError) throw error;
    throw new HttpError(400, (error as Error).message);
  }
}

function requestRewind(room: Room, actor: User, revision: number, target: number, now: number): number | undefined {
  const { session } = room;
  if (!session.game.canRewind(session.head, target)) throw new HttpError(400, "Choose an earlier playable position on the live line.");
  const resigned = session.game.view(session.head).resigned ?? [];
  const voters = new Map<string, User>();
  for (const [seat, { user }] of room.slots.entries()) {
    if (user && user.key !== actor.key && !resigned.includes(seat)) voters.set(user.key, user);
  }
  const remaining = [...voters.values()];
  room.draw = null;
  if (remaining.length === 0) return ruleAction(() => session.rewind(revision, target, now));
  room.rewind = { proposal: revision + 1, target, requester: actor, remaining };
  session.pauseClock(now);
  session.invalidate(revision);
  return undefined;
}

function vote(room: Room, actor: User, revision: number, accept: boolean, now: number): number | undefined {
  const pending = room.rewind;
  if (!pending || (!pending.remaining.some(participant => participant.key === actor.key)
    && (accept || pending.requester.key !== actor.key))) {
    throw new HttpError(403, "You do not have an outstanding rewind vote.");
  }
  if (!accept) {
    room.rewind = null;
    room.session.startClock(now);
    room.session.invalidate(revision);
    return undefined;
  }
  pending.remaining = pending.remaining.filter(participant => participant.key !== actor.key);
  if (!pending.remaining.length) {
    const head = ruleAction(() => room.session.rewind(revision, pending.target, now));
    room.rewind = null;
    room.session.startClock(now);
    return head;
  }
  room.session.invalidate(revision);
  return undefined;
}
