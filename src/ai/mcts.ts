import type { Algorithm } from "./agent.js";
import type { Inference } from "./inference.js";
import type { WorkerGame } from "./native.js";
import type { EngineReport, SearchRequest } from "./protocol.js";

export class NativeMcts implements Algorithm<"mcts"> {
  constructor(private readonly line: WorkerGame, private readonly networks: Inference) {}

  resident() { return this.networks.resident?.() ?? []; }

  async search(request: SearchRequest<"mcts">): Promise<EngineReport<"mcts">> {
    const { root, settings, checkpoint, seed, stopAt, includeOwnership } = request;
    if (checkpoint && settings.checkpointId !== checkpoint.id) throw new Error("The selected model changed.");
    const client = this.line.sync(request);
    const network = settings.checkpointId ? await this.networks.select(settings.checkpointId, checkpoint) : undefined;
    if (network?.model.id !== settings.checkpointId) throw new Error("The selected model is unavailable.");
    client.select(settings.evaluator, network?.model);
    // Worker startup and branch replay also consume the live clock.
    const timeMs = stopAt === undefined ? undefined : Math.max(0, stopAt - Date.now());
    const operation = request.operation === "play"
      ? { operation: "play", temperature: settings.temperature } as const : { operation: "review" } as const;
    let result = client.analyze({ ...operation, seed, timeMs, visits: settings.visits, puct: settings.puct,
      searchUtility: settings.searchUtility, actions: root.prefix, ownership: includeOwnership });
    try {
      while ("ticket" in result) {
        if (!network) throw new Error("Missing neural model for search.");
        const prediction = await network.predict(result.input);
        result = client.resume({ ticket: result.ticket, prediction });
      }
      return result;
    } catch (error) {
      client.cancel();
      throw error;
    }
  }
}
