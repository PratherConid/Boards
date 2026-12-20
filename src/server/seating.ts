import type { EngineOptions } from "../ai/types.js";
import { availableAlgorithms, readEngine } from "../ai/settings.js";
import type { OpenGame } from "../games/catalog.js";
import type { User } from "./accounts.js";
import type { SeatPlan } from "../match/protocol.js";
import { HttpError } from "./errors.js";
import type { Slot } from "./room-state.js";

export function planSeats(input: readonly SeatPlan[], game: OpenGame["info"], options: EngineOptions,
  host: User, lookup: (name: string) => User): Slot[] {
  if (input.length !== game.seats.length) throw new HttpError(400, "Choose an assignment for every seat.");
  const slots: Slot[] = input.map(entry => {
    if (entry === "open") return { user: null, invitation: null };
    if (entry === "host") return { user: host, invitation: null };
    if ("engine" in entry) {
      try {
        const engine = readEngine(entry.engine, "server", options);
        if (!availableAlgorithms(game, "server").includes(engine.algorithm)) throw new Error("This AI algorithm is unavailable for this game.");
        return { engine, user: null, invitation: null };
      } catch (error) {
        throw new HttpError(400, (error as Error).message);
      }
    }
    const invitation = lookup(entry.invite);
    if (invitation.key === host.key) throw new HttpError(400, "Choose yourself directly instead of inviting your own account.");
    return { user: null, invitation };
  });
  if (slots.every(slot => slot.engine)) {
    throw new HttpError(400, "Reserve at least one online seat for a player. Use local play for AI-only games.");
  }
  return slots;
}
