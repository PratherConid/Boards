import { asObject } from "../../../match/input.js";
import { HttpError } from "../../../server/errors.js";
import type { GoGameConfig } from "../config.js";

export function validateOnlineGo(config: GoGameConfig): void {
  const rules = asObject(config.rules);
  if (typeof rules.seatCount !== "number" || !Number.isInteger(rules.seatCount) || rules.seatCount < 1 || rules.seatCount > 12
      || !Array.isArray(rules.stones) || rules.stones.length > 16
      || !Array.isArray(rules.turns) || rules.turns.length > 128) {
    throw new HttpError(400, "This Go rules configuration exceeds the online limits.");
  }
}
