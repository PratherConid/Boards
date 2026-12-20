import type { Decision } from "../match/session.js";
import type { User } from "./accounts.js";
import { asObject, HttpError, nonnegativeInteger } from "./errors.js";
import type { Room } from "./room.js";

/** Decode the request envelope here. Only the game can validate a decision,
 * and only the room can authorize and commit an operation. */
export function applyMatchMutation(room: Room, user: User, revision: number, input: unknown): number | undefined {
  const action = asObject(input);
  switch (action.kind) {
    case "play":
      return room.play(user, revision, action.decision as Decision);
    case "resign":
      return room.resign(user, revision, nonnegativeInteger(action.seat, "seat"));
    case "variation":
      return room.vary(user, revision, nonnegativeInteger(action.parent, "parent node"), action.decision as Decision);
    case "rewind":
      return room.requestRewind(user, revision,
        action.target === undefined ? undefined : nonnegativeInteger(action.target, "rewind position"));
    case "vote":
      if (typeof action.accept !== "boolean") throw new HttpError(400, "Supply a vote.");
      return room.vote(user, revision, nonnegativeInteger(action.proposal, "rewind proposal"), action.accept);
    case "offer-draw":
      return room.offerDraw(user, revision);
    case "cancel-draw":
      return room.respondToDraw(user, revision, nonnegativeInteger(action.proposal, "draw proposal"), "withdraw");
    case "answer-draw":
      if (typeof action.accept !== "boolean") throw new HttpError(400, "Choose whether to accept the draw.");
      return room.respondToDraw(user, revision, nonnegativeInteger(action.proposal, "draw proposal"), action.accept ? "accept" : "decline");
    default:
      throw new HttpError(400, "Unknown match action.");
  }
}
