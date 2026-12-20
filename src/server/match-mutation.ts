import type { MatchMutation } from "../match/mutation.js";
import type { User } from "./accounts.js";
import type { Room } from "./room.js";

/** Each command still needs the room's revision and authorization checks. */
export function applyMatchMutation(room: Room, user: User, revision: number, action: MatchMutation): number | undefined {
  switch (action.kind) {
    case "play": return room.play(user, revision, action.decision);
    case "resign": return room.resign(user, revision, action.seat);
    case "variation": return room.vary(user, revision, action.parent, action.decision);
    case "rewind": return room.requestRewind(user, revision, action.target);
    case "vote": return room.vote(user, revision, action.proposal, action.accept);
    case "offer-draw": return room.offerDraw(user, revision);
    case "cancel-draw": return room.respondToDraw(user, revision, action.proposal, "withdraw");
    case "answer-draw": return room.respondToDraw(user, revision, action.proposal, action.accept ? "accept" : "decline");
  }
  const missing: never = action;
  throw new Error(`Unhandled match command ${JSON.stringify(missing)}.`);
}
