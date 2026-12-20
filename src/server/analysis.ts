import { checkpointFor, publicInfo } from "../ai/evaluators.js";
import { isExternalEngine } from "../ai/external-settings.js";
import type { ModelLibrary } from "../ai/model-library.js";
import { randomUUID } from "node:crypto";
import { algorithms, engineCheckpointId, readEngine } from "../ai/settings.js";
import type { ReportProgress, SearchRequest } from "../ai/protocol.js";
import type { RemoteSearch, ServerInfo } from "../ai/remote.js";
import { uniformIndex } from "../core/chance.js";
import { spawnAgent } from "./engine-worker.js";
import type { EngineRegistry } from "./external-engines/registry.js";
import { SearchQueue } from "./search-queue.js";
import { HttpError } from "./errors.js";

function serverRequest({ config, actor, line, operation, prefix, settings: input, timeMs }: RemoteSearch,
  models: ModelLibrary): SearchRequest {
  const settings = readEngine(input, "server");
  return {
    root: { match: randomUUID(), revision: 0, actor, node: line.length, prefix },
    config, settings, line, operation, seed: uniformIndex(2 ** 32), includeOwnership: true,
    checkpoint: checkpointFor(models.get(config.game), engineCheckpointId(settings)),
    stopAt: timeMs === undefined ? undefined : Date.now() + timeMs,
  };
}

/** One bounded review lane, independent of the clocked online seats. A
 * disconnected caller drops out before starting or discards its response. */
export class ServerAnalysis {
  private readonly agent;
  private readonly queue = new SearchQueue(() => this.agent.stop());
  private closed = false;
  readonly info: ServerInfo;

  constructor(engines: EngineRegistry, private readonly models: ModelLibrary = new Map()) {
    this.agent = spawnAgent(engines);
    const checkpoints = Object.fromEntries(Array.from(models, ([game, files]) =>
      [game, files.map(publicInfo)]));
    this.info = { version: randomUUID(), checkpoints, engines: engines.catalog };
  }

  async search(body: RemoteSearch, signal: AbortSignal, progress?: ReportProgress) {
    if (this.queue.size >= 8) throw new HttpError(429, "Server analysis is busy. Try again shortly.");
    try {
      const request = serverRequest(body, this.models);
      if (request.operation === "continuous") {
        const { settings } = request;
        const engineId = isExternalEngine(settings) ? settings.engineId : undefined;
        const engines = this.info.engines[request.config.game];
        if (!algorithms[settings.algorithm].review(engines, engineId).continuous) {
          throw new Error("Live analysis is unavailable for this selection.");
        }
      }
      return await this.queue.run(signal, async () => {
        if (!this.closed) return this.agent.search(request, progress);
      });
    } catch (error) {
      if (signal.aborted) return;
      throw new HttpError(400, (error as Error).message);
    }
  }

  close() {
    this.closed = true;
    this.agent.stop();
  }
}
