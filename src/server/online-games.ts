import { onlineRestriction } from "../match/game-modes.js";
import { HttpError } from "./errors.js";
import { validateOnlineDots } from "../games/dots/server/limits.js";
import { validateOnlineGo } from "../games/go/server/limits.js";

const validators = new Map([
  ["dots", validateOnlineDots],
  ["go", validateOnlineGo],
]);

export function validateOnlineGame(config: Record<string, unknown>): void {
  if (typeof config.game !== "string") return;
  const restriction = onlineRestriction(config.game);
  if (restriction) throw new HttpError(400, restriction);
  validators.get(config.game)?.(config);
}
