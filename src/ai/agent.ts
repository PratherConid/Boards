import type { RecordEvent } from "../core/game-tree.js";
import { recordKey } from "../core/record-key.js";
import { channel } from "../engine/transport.js";
import type { EngineReport, Response, SearchRequest } from "./protocol.js";

/** An isolated native or WebAssembly rules instance. Replay only the supplied
 * line. No clock, chat, account data or unrelated variation enters a worker. */
export class SearchAgent {
  private readonly send = channel();
  private identity?: string;
  private evaluatorKey?: string;
  private events: string[] = [];

  private advance(event: RecordEvent) {
    switch (event.kind) {
      case "move": return { op: "play", move: event.move };
      case "chance": return { op: "resolve", outcome: event.outcome };
      case "timeout":
      case "resign": return { op: event.kind, actor: event.actor };
      default: throw new Error("Cannot search past the end of a game.");
    }
  }

  search({ root, config, line, settings, checkpoint, seed, stopAt, includeOwnership }: SearchRequest): EngineReport {
    if (Boolean(settings.checkpointId) !== Boolean(checkpoint)) throw new Error("The selected checkpoint is unavailable.");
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
    const key = JSON.stringify([settings.evaluator, settings.checkpointId, checkpoint]);
    if (this.evaluatorKey !== key) {
      this.send({ op: "evaluator", id: settings.evaluator, checkpoint });
      this.evaluatorKey = key;
    }
    // Worker startup and branch replay also consume the live clock.
    const timeMs = stopAt === undefined ? undefined : Math.max(0, stopAt - Date.now());
    return this.send({ position, op: "analyze", seed, timeMs, visits: settings.visits, actions: root.prefix, ownership: includeOwnership });
  }

  respond(request: SearchRequest): Response {
    try {
      return { root: request.root, analysis: this.search(request) };
    } catch (error) {
      return { root: request.root, error: (error as Error).message };
    }
  }
}
