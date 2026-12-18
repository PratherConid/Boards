import { SearchAgent } from "./agent.js";
import type { InferenceBackend } from "./inference.js";
import { NativeMcts } from "./mcts.js";
import type { ChosenMove, SearchRequest } from "./protocol.js";
import type { SamplingId } from "./types.js";
import type { RecordEvent } from "../core/game-tree.js";
import type { MoveChoice } from "../core/move.js";
import { recordKey } from "../core/record-key.js";
import { channel } from "../engine/transport.js";

/** Native algorithms share one private replay of the branch in this worker. */
export class NativeLine {
  private readonly send = channel();
  private identity?: string;
  private events: string[] = [];
  private revision = 0;

  private advance(event: RecordEvent) {
    switch (event.kind) {
      case "move": return { op: "play", move: event.move };
      case "chance": return { op: "resolve", outcome: event.outcome };
      case "timeout":
      case "resign": return { op: event.kind, actor: event.actor };
      default: throw new Error("Cannot search past the end of a game.");
    }
  }

  sync({ root, config, line }: SearchRequest) {
    const identity = JSON.stringify([root.match, config]);
    if (this.identity !== identity) {
      this.send({ op: "init", config });
      this.events = [];
      this.revision++;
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
    return { send: this.send, position, revision: this.revision };
  }
}

export function nativeAlgorithms(backend?: InferenceBackend) {
  const line = new NativeLine();
  const sampling = {
    async search(request: SearchRequest<SamplingId>): Promise<ChosenMove> {
      const { send, position } = line.sync(request);
      const choice = send<MoveChoice>({ position, op: "sample", algorithm: request.settings.algorithm,
        seed: request.seed, actions: request.root.prefix });
      return { choice, sampled: true };
    },
  };
  return {
    mcts: new NativeMcts(line, backend),
    random: sampling,
    "random-no-eye-fill": sampling,
  };
}

export function nativeAgent(backend?: InferenceBackend) {
  return new SearchAgent(nativeAlgorithms(backend));
}
