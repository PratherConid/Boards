import type { Algorithm } from "./agent.js";
import { Networks, type InferenceBackend } from "./inference.js";
import type { WorkerGame } from "./native.js";
import type { Analysis, SearchRequest } from "./protocol.js";

export class NativeMcts implements Algorithm<"mcts"> {
  private readonly networks: Networks;

  constructor(private readonly line: WorkerGame, backend: InferenceBackend = "wasm") {
    this.networks = new Networks(backend);
  }

  resident() { return this.networks.ids(); }

  async search(request: SearchRequest<"mcts">): Promise<Analysis> {
    const { root, settings, checkpoint, seed, stopAt, includeOwnership } = request;
    if (checkpoint && settings.checkpointId !== checkpoint.id) throw new Error("The selected model changed.");
    const model = checkpoint ?? (settings.checkpointId ? this.networks.get(settings.checkpointId)?.model : undefined);
    if (model?.id !== settings.checkpointId) throw new Error("The selected model is unavailable.");
    const client = this.line.sync(request);
    client.select(settings.evaluator, model);
    const network = model && await this.networks.load(model);
    // Worker startup and branch replay also consume the live clock.
    const timeMs = stopAt === undefined ? undefined : Math.max(0, stopAt - Date.now());
    let result = client.analyze({ seed, timeMs, visits: settings.visits, actions: root.prefix, ownership: includeOwnership });
    try {
      while ("evaluation" in result) {
        if (!network) throw new Error("Missing neural model for search.");
        const prediction = await network.predict(result.evaluation);
        result = client.resume({ ticket: result.ticket, prediction });
      }
      return result;
    } catch (error) {
      client.cancel();
      throw error;
    }
  }
}
