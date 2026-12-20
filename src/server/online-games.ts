import type { GameRequest } from "../games/catalog.js";
import { onlineRestriction } from "../match/game-modes.js";
import { HttpError } from "./errors.js";
import { validateOnlineGo } from "../games/go/server/limits.js";

export function validateOnlineGame(config: GameRequest): void {
  const restriction = onlineRestriction(config.game);
  if (restriction) throw new HttpError(400, restriction);
  if (config.game === "go") validateOnlineGo(config);
}
