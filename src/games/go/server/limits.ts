import { asObject, HttpError } from "../../../server/errors.js";

export function validateOnlineGo(config: Record<string, unknown>): void {
  const rules = asObject(config.rules);
  if (typeof rules.seatCount !== "number" || !Number.isInteger(rules.seatCount) || rules.seatCount < 1 || rules.seatCount > 12
      || !Array.isArray(rules.stones) || rules.stones.length > 16
      || !Array.isArray(rules.turns) || rules.turns.length > 128) {
    throw new HttpError(400, "This Go rules configuration exceeds the online limits.");
  }
}
