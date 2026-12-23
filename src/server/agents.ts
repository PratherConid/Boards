import { spawnAgent } from "./engine-worker.js";
import { EngineRegistry } from "./external-engines/registry.js";
import { engineMove } from "../ai/decision.js";
import type { SearchRoot } from "../ai/protocol.js";
import type { Matches } from "./matches.js";
import { HttpError } from "./errors.js";
import type { ServerInference } from "./inference.js";

/** One FIFO for the server. A long game gets one turn at a time, and a
 * queued match costs only an ID. Search never runs inside a transaction. */
export class ServerAgents {
  private readonly client;
  private readonly queue: Set<string>;
  private active?: SearchRoot;
  private closed = false;
  private readonly unsubscribe: () => void;

  constructor(private readonly matches: Matches, engines = new EngineRegistry(), inference?: ServerInference) {
    this.client = spawnAgent(engines, inference);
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
        const turn = this.matches.engineRequest(id);
        if (!turn) continue;
        const { fallback, ...request } = turn;
        this.active = request.root;
        let used = request.settings;
        const report = await this.client.search(request).catch(error => {
          // Cancellation resolves without a move. A failed executable must not
          // strand an unattended online seat. Keep the same root and deadline.
          if (!fallback || this.closed) throw error;
          console.warn(`Using the built-in AI for one turn of match ${id}.`, error);
          used = fallback;
          return this.client.search({ ...request, settings: fallback });
        });
        this.active = undefined;
        if (report && !this.closed) this.matches.playEngine(request, engineMove(report, used), used);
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
