import { Network, type InferenceBackend, type Observation } from "./inference.js";
import type { Id64 } from "../core/id.js";
import type { RecordEvent } from "../core/game-tree.js";
import { recordKey } from "../core/record-key.js";
import { channel } from "../engine/transport.js";
import type { EngineReport, Response, SearchRequest } from "./protocol.js";

interface Pending {
  readonly ticket: Id64;
  readonly evaluation: Observation;
}

/** An isolated native or WebAssembly rules instance. Replay only the supplied
 * line. No clock, chat, account data or unrelated variation enters a worker. */
export class SearchAgent {
  private readonly send = channel();
  private identity?: string;
  private evaluatorKey?: string;
  private network?: Network;
  private events: string[] = [];

  constructor(private readonly backend: InferenceBackend = "wasm") {}

  private advance(event: RecordEvent) {
    switch (event.kind) {
      case "move": return { op: "play", move: event.move };
      case "chance": return { op: "resolve", outcome: event.outcome };
      case "timeout":
      case "resign": return { op: event.kind, actor: event.actor };
      default: throw new Error("Cannot search past the end of a game.");
    }
  }

  async search({ root, config, line, settings, checkpoint, seed, stopAt, includeOwnership }: SearchRequest): Promise<EngineReport> {
    if (checkpoint && settings.checkpointId !== checkpoint.id) throw new Error("The selected model changed.");
    const model = checkpoint ?? (settings.checkpointId ? this.network?.model : undefined);
    if (model?.id !== settings.checkpointId) throw new Error("The selected model is unavailable.");
    const identity = JSON.stringify([root.match, config]);
    if (this.identity !== identity) {
      this.send({ op: "init", config });
      this.events = [];
      this.evaluatorKey = undefined;
      this.identity = identity;
    }
    const serialized = line.map(recordKey);
    let shared = 0;
    while (shared < serialized.length && this.events[shared] === serialized[shared]) shared++;
    if (shared < this.events.length) {
      this.send({ op: "rollback", length: shared + 1 });
      this.events.length = shared;
    }
    for (let i = shared; i < line.length; ++i) {
      this.send({ position: i, ...this.advance(line[i]) });
      this.events.push(serialized[i]);
    }

    const position = line.length;
    if (this.send({ position, op: "actor" }) !== root.actor) throw new Error("The search root has changed.");
    const key = JSON.stringify([settings.evaluator, settings.checkpointId]);
    if (this.evaluatorKey !== key) {
      this.send({ op: "evaluator", id: settings.evaluator, checkpoint: model?.spec });
      this.evaluatorKey = key;
    }
    if (model && this.network?.model.id !== model.id) {
      const next = await Network.load(model, this.backend);
      await this.network?.release();
      this.network = next;
    }
    // Worker startup and branch replay also consume the live clock.
    const timeMs = stopAt === undefined ? undefined : Math.max(0, stopAt - Date.now());
    let result = this.send<EngineReport | Pending>({ position, op: "analyze", seed, timeMs, visits: settings.visits, actions: root.prefix, ownership: includeOwnership });
    try {
      while ("evaluation" in result) {
        if (!this.network || !model) throw new Error("Missing neural model for search.");
        const prediction = await this.network.predict(result.evaluation);
        result = this.send<EngineReport | Pending>({ op: "resume", ticket: result.ticket, prediction });
      }
      return result;
    } catch (error) {
      this.send({ op: "cancel" });
      throw error;
    }
  }

  async respond(request: SearchRequest): Promise<Response> {
    try {
      return { root: request.root, analysis: await this.search(request) };
    } catch (error) {
      return { root: request.root, error: (error as Error).message };
    }
  }
}
