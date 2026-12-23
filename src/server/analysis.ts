import { checkpointFor, publicInfo } from "../ai/evaluators.js";
import { isExternalEngine, programSettingsIssue } from "../ai/external-settings.js";
import { operationIssue } from "../ai/capabilities.js";
import type { ModelLibrary } from "../ai/model-library.js";
import { randomUUID } from "node:crypto";
import { algorithmCapabilities, engineCheckpointId, readEngine } from "../ai/settings.js";
import type { ReportProgress, SearchRequest } from "../ai/protocol.js";
import type { RemoteSearch, ServerInfo } from "../ai/remote.js";
import { uniformIndex } from "../core/chance.js";
import { spawnAgent } from "./engine-worker.js";
import type { EngineRegistry } from "./external-engines/registry.js";
import { SearchQueue } from "./search-queue.js";
import { HttpError } from "./errors.js";
import type { ServerInference } from "./inference.js";

function serverRequest({ config, actor, line, operation, prefix, settings: input, timeMs }: RemoteSearch,
  models: ModelLibrary, catalog: ServerInfo["engines"]): SearchRequest {
  const settings = readEngine(input, "server");
  const engines = catalog[config.game];
  const issue = operationIssue(algorithmCapabilities(settings, engines), operation, prefix)
    ?? (isExternalEngine(settings) ? programSettingsIssue(settings, engines?.[settings.algorithm]) : undefined);
  if (issue) throw new Error(issue);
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

  constructor(engines: EngineRegistry, private readonly models: ModelLibrary = new Map(), inference?: ServerInference) {
    this.agent = spawnAgent(engines, inference);
    const checkpoints = Object.fromEntries(Array.from(models, ([game, files]) =>
      [game, files.map(publicInfo)]));
    this.info = { version: randomUUID(), checkpoints, engines: engines.catalog };
  }

  async search(body: RemoteSearch, signal: AbortSignal, progress?: ReportProgress) {
    if (this.queue.size >= 8) throw new HttpError(429, "Server analysis is busy. Try again shortly.");
    try {
      const request = serverRequest(body, this.models, this.info.engines);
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
