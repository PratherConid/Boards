import { MessageChannel, Worker, type MessagePort } from "node:worker_threads";
import { AgentClient } from "../ai/client.js";
import type { ExternalId, ExternalResult, ExternalTurn, ExternalUpdate } from "../ai/external.js";
import type { EngineRegistry } from "./external-engines/registry.js";

export interface WorkerContext {
  readonly role: "live" | "review";
  readonly external: MessagePort;
}

export type ExternalReply<Id extends ExternalId = ExternalId> =
  { result: ExternalResult<Id> } | { update: ExternalUpdate<Id> } | { error: string };

/** Only normalized turns cross this channel. Keep subprocesses in the server
 * so killing a search worker also cancels its lease on a running engine. */
export function spawnAgent(engines: EngineRegistry, role: WorkerContext["role"]) {
  return new AgentClient((receive, failed) => {
    const { port1, port2 } = new MessageChannel();
    const cancelled = new AbortController();
    const worker = new Worker(new URL("./ai-worker.js", import.meta.url), {
      workerData: { role, external: port2 } satisfies WorkerContext, transferList: [port2],
    });
    port1.on("message", async (turn: ExternalTurn) => {
      try {
        const result = await engines.run(turn, cancelled.signal, update => {
          port1.postMessage({ update } satisfies ExternalReply);
        });
        port1.postMessage({ result } satisfies ExternalReply);
      } catch (error) {
        if (cancelled.signal.aborted) return;
        // OS failures may contain local paths. Only protocol-level feedback
        // should leave this process.
        if ((error as NodeJS.ErrnoException).code) console.warn("External engine failed.", error);
        const message = (error as NodeJS.ErrnoException).code ? "External engine unavailable." : (error as Error).message;
        port1.postMessage({ error: message } satisfies ExternalReply);
      }
    });
    const disconnect = () => {
      cancelled.abort();
      port1.close();
    };
    worker.on("message", receive);
    worker.on("error", error => failed(error.message));
    worker.on("exit", () => { disconnect(); failed("The engine worker exited."); });
    return {
      send: request => worker.postMessage(request),
      stop: () => { disconnect(); void worker.terminate(); },
    };
  });
}
