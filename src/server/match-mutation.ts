import type { Decision } from "../match/session.js";
import type { User } from "./accounts.js";
import { asObject, HttpError, nonnegativeInteger } from "./errors.js";
import type { Room } from "./room.js";

export function applyMatchMutation(room: Room, actor: User, revision: number, input: unknown, now: number): number | undefined {
  const mutation = asObject(input);
  const seat = room.requireSeat(actor);
  const session = room.session;
  if (mutation.kind === "vote" && mutation.proposal !== undefined) {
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
  if (session.game.view(session.head).resigned?.includes(seat)) throw new HttpError(403, "This seat has resigned.");

  switch (mutation.kind) {
    case "play":
      if (session.game.view(session.head).actor !== seat) throw new HttpError(403, "It is another player's turn.");
      return ruleAction(() => {
        const node = session.submit(revision, mutation.decision as Decision, now);
        if (room.draw && room.draw.key !== actor.key) room.draw = null;
        return node;
      });
    case "resign":
      return ruleAction(() => session.resign(revision, seat, now));
    case "rewind":
      return requestRewind(room, actor, revision, nonnegativeInteger(mutation.target, "rewind position"), now);
    case "offer-draw":
      if (!session.game.info.allowAgreedDraw) throw new HttpError(400, "A draw by agreement is unavailable.");
      if (room.draw) throw new HttpError(409, "A draw offer is already pending.");
      room.draw = actor;
      return undefined;
    case "cancel-draw":
      if (room.draw?.key !== actor.key) throw new HttpError(403, "You have no draw offer to withdraw.");
      room.draw = null;
      return undefined;
    case "answer-draw": {
      if (!room.draw || room.draw.key === actor.key) throw new HttpError(403, "You have no draw offer to answer.");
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
  if (!session.game.isAncestor(target, session.head)) throw new HttpError(400, "Choose an earlier position on the live line.");
  const resigned = session.game.view(session.head).resigned ?? [];
  const remaining = room.slots.flatMap((slot, i) => slot.user && slot.user.key !== actor.key && !resigned.includes(i) ? [slot.user] : []);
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
