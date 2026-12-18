import type { Algorithm } from "./agent.js";
import { Networks, type InferenceBackend, type Observation } from "./inference.js";
import type { NativeLine } from "./native.js";
import type { Id64 } from "../core/id.js";
import type { Analysis, SearchRequest } from "./protocol.js";

type NativeReply = Analysis | {
  readonly ticket: Id64;
  readonly evaluation: Observation;
};

export class NativeMcts implements Algorithm<"mcts"> {
  private evaluatorKey?: string;
  private readonly networks: Networks;

  constructor(private readonly line: NativeLine, backend: InferenceBackend = "wasm") {
    this.networks = new Networks(backend);
  }

  resident() { return this.networks.ids(); }

  async search(request: SearchRequest<"mcts">): Promise<Analysis> {
    const { root, settings, checkpoint, seed, stopAt, includeOwnership } = request;
    if (checkpoint && settings.checkpointId !== checkpoint.id) throw new Error("The selected model changed.");
    const model = checkpoint ?? (settings.checkpointId ? this.networks.get(settings.checkpointId)?.model : undefined);
    if (model?.id !== settings.checkpointId) throw new Error("The selected model is unavailable.");
    const { send, position, revision } = this.line.sync(request);
    const key = JSON.stringify([revision, settings.evaluator, settings.checkpointId]);
    if (this.evaluatorKey !== key) {
      send({ op: "evaluator", id: settings.evaluator, checkpoint: model?.spec });
      this.evaluatorKey = key;
    }
    const network = model && await this.networks.load(model);
    // Worker startup and branch replay also consume the live clock.
    const timeMs = stopAt === undefined ? undefined : Math.max(0, stopAt - Date.now());
    let result = send<NativeReply>({ position, op: "analyze", seed, timeMs, visits: settings.visits, actions: root.prefix, ownership: includeOwnership });
    try {
      while ("evaluation" in result) {
        if (!network) throw new Error("Missing neural model for search.");
        const prediction = await network.predict(result.evaluation);
        result = send<NativeReply>({ op: "resume", ticket: result.ticket, prediction });
      }
      return result;
    } catch (error) {
      send({ op: "cancel" });
      throw error;
    }
  }
}
