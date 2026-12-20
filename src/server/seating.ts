import type { EngineOptions } from "../ai/types.js";
import { availableAlgorithms, readEngine } from "../ai/settings.js";
import type { OpenGame } from "../games/catalog.js";
import type { User } from "./accounts.js";
import { asObject, HttpError } from "./errors.js";
import type { Slot } from "./room-state.js";

export function planSeats(input: unknown, game: OpenGame["info"], options: EngineOptions,
  host: User, lookup: (name: unknown) => User): Slot[] {
  if (!Array.isArray(input) || input.length !== game.seats.length) throw new HttpError(400, "Choose an assignment for every seat.");
  const slots: Slot[] = input.map(entry => {
    if (entry === "open") return { user: null, invitation: null };
    if (entry === "host") return { user: host, invitation: null };
    const data = asObject(entry);
    if ("engine" in data) {
      if ("invite" in data) throw new HttpError(400, "Choose either a player or an AI.");
      try {
        const engine = readEngine(data.engine, "server", options);
        if (!availableAlgorithms(game, "server").includes(engine.algorithm)) throw new Error("This AI algorithm is unavailable for this game.");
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
