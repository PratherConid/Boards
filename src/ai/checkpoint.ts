import type { EvaluatorInfo } from "../core/rules.js";
import { channel } from "../engine/transport.js";
import type { GameConfig } from "../games/catalog.js";
import type { Checkpoint } from "./evaluators.js";

/** Validate in an isolated Rust instance so loading a file cannot change an
 * ongoing search. The encoder ID determines which registrations can use it. */
export function checkpointReader(config: GameConfig) {
  const send = channel();
  const { evaluators } = send<{ evaluators: EvaluatorInfo[] }>({ op: "init", config });
  return (text: string, name: string): Checkpoint => {
    const id = name.replace(/\.json$/i, "");
    if (!id.trim()) throw new Error("Give the checkpoint a name.");
    const weights = JSON.parse(text);
    if (!weights || typeof weights.encoder !== "string") throw new Error("Choose a Boards neural model in JSON format.");
    const entry = evaluators.find(e => e.encoder === weights.encoder);
    if (!entry) throw new Error("No evaluator for this game accepts that checkpoint.");
    send({ op: "evaluator", id: entry.id, checkpoint: weights });
    return { id, encoder: weights.encoder, weights };
  };
}
