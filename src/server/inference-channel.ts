import { MessageChannel, type MessagePort } from "node:worker_threads";
import type { Inference, Prediction, Predictor } from "../ai/inference.js";
import type { SearchRequest } from "../ai/protocol.js";
import type { Checkpoint } from "../ai/types.js";
import type { ServerInference } from "./inference.js";

type Query = { id: string; observation?: string };
type Reply = { model: Predictor["model"] } | { prediction: string } | { error: string };

/** Only the host can supply a checkpoint. A cancelled worker loses its
 * private port while the server can finish and reuse an in-flight load. */
export function inferenceChannel(service: ServerInference, signal: AbortSignal) {
  const { port1, port2 } = new MessageChannel();
  let selected: Checkpoint | undefined;
  signal.addEventListener("abort", () => port1.close(), { once: true });
  port1.on("message", async ({ id, observation }: Query) => {
    try {
      if (selected?.id !== id) throw new Error("The selected model is unavailable.");
      if (observation === undefined) {
        port1.postMessage({ model: { id, spec: selected.spec } } satisfies Reply);
      } else {
        const prediction = await service.predict(selected, observation, signal);
        if (prediction !== undefined) port1.postMessage({ prediction } satisfies Reply);
      }
    } catch (error) {
      if (!signal.aborted) port1.postMessage({ error: (error as Error).message } satisfies Reply);
    }
  });
  return {
    port: port2,
    bind({ checkpoint, ...request }: SearchRequest): SearchRequest {
      selected = checkpoint;
      return request;
    },
  };
}

/** One outstanding prediction per search lane, in the same order as the
 * engine's tickets. Only the search worker parses the observation replies. */
export function serverNetworks(port: MessagePort): Inference {
  const ask = (query: Query) => new Promise<Reply>((resolve, reject) => {
    port.once("message", (reply: Reply) => {
      if ("error" in reply) reject(new Error(reply.error));
      else resolve(reply);
    });
    port.postMessage(query);
  });
  return {
    async select(id) {
      const selected = await ask({ id });
      if (!("model" in selected)) throw new Error("Expected a model definition.");
      return {
        model: selected.model,
        async predict(input) {
          const reply = await ask({ id, observation: JSON.stringify(input) });
          if (!("prediction" in reply)) throw new Error("Expected a neural prediction.");
          return JSON.parse(reply.prediction) as Prediction;
        },
      };
    },
  };
}
