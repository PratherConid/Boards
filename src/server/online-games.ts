import { onlineRestriction } from "../match/game-modes.js";
import { HttpError } from "./errors.js";
import { validateOnlineGo } from "../games/go/server/limits.js";

export function validateOnlineGame(config: Record<string, unknown>): void {
  if (typeof config.game !== "string") return;
  const restriction = onlineRestriction(config.game);
  if (restriction) throw new HttpError(400, restriction);
  if (config.game === "go") validateOnlineGo(config);
}
