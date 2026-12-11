import { asObject, HttpError } from "../errors.js";
import { fitsOnlineGraph } from "./board-limits.js";

export function validateOnlineDots(config: Record<string, unknown>): void {
  if (config.board === undefined) return;
  if (!fitsOnlineGraph(asObject(config.board)) || !Array.isArray(config.faces) || config.faces.length > 4096) {
    throw new HttpError(400, "This custom board exceeds the online limits.");
  }
}
