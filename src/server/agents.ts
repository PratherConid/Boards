import { Worker } from "node:worker_threads";
import { AgentClient } from "../ai/client.js";
import { engineMove } from "../match/engine.js";
import type { SearchRoot } from "../ai/protocol.js";
import type { Matches } from "./matches.js";
import { HttpError } from "./errors.js";

export function spawnAgent(url = new URL("./ai-worker.js", import.meta.url)): AgentClient {
  return new AgentClient((receive, failed) => {
    const worker = new Worker(url);
    worker.on("message", receive);
    worker.on("error", error => failed(error.message));
    worker.on("exit", () => failed("The engine worker exited."));
    return { send: request => worker.postMessage(request), stop: () => { void worker.terminate(); } };
  });
}

/** One FIFO for the server. A long game gets one turn at a time, and a
 * queued match costs only an ID. Search never runs inside a transaction. */
export class ServerAgents {
  private readonly client = spawnAgent();
  private readonly queue: Set<string>;
  private active?: SearchRoot;
  private closed = false;
  private readonly unsubscribe: () => void;

  constructor(private readonly matches: Matches) {
    this.queue = new Set(matches.engineTurns());
    this.unsubscribe = matches.onCommit(room => {
      if (this.active?.match === room.id) {
        if (this.active.revision === room.session.revision && room.activeEngine) return;
        this.client.stop();
      }
      if (room.activeEngine) this.queue.add(room.id);
      else this.queue.delete(room.id);
      this.schedule();
    });
    this.schedule();
  }

  close() {
    this.closed = true;
    this.unsubscribe();
    this.queue.clear();
    this.client.stop();
  }

  private scheduled = false;
  private schedule() {
    if (this.closed || this.scheduled || !this.queue.size) return;
    this.scheduled = true;
    setImmediate(() => { void this.drain(); });
  }

  private async drain() {
    while (!this.closed && this.queue.size) {
      const id = this.queue.values().next().value!;
      this.queue.delete(id);
      try {
        const request = this.matches.engineRequest(id);
        if (!request) continue;
        this.active = request.root;
        const report = await this.client.search(request);
        this.active = undefined;
        if (report && !this.closed) this.matches.playEngine(request, engineMove(report, request.settings.temperature));
      } catch (error) {
        this.active = undefined;
        if (!(error instanceof HttpError && error.status === 409)) {
          console.error(`Engine turn failed for match ${id}.`, error);
        }
      }
    }
    this.scheduled = false;
  }
}
