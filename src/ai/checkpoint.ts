import { channel } from "../engine/transport.js";
import type { GameConfig } from "../games/catalog.js";

/** Use the same Rust decoder as inference, without disturbing an ongoing
 * search or attaching experimental weights to a game record. */
export function readCheckpoint(text: string, config: GameConfig): object {
  const weights: unknown = JSON.parse(text);
  if (!weights || typeof weights !== "object" || Array.isArray(weights)) {
    throw new Error("Choose a Boards neural model in JSON format.");
  }
  const send = channel();
  send({ op: "init", config });
  send({ op: "model", checkpoint: weights });
  return weights;
}
