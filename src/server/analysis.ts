import { checkpointFor, publicInfo } from "../ai/evaluators.js";
import type { ModelLibrary } from "../ai/model-library.js";
import { randomUUID } from "node:crypto";
import { engineCheckpointId, readEngine } from "../ai/settings.js";
import type { SearchRequest } from "../ai/protocol.js";
import type { ServerInfo } from "../ai/remote.js";
import { uniformIndex } from "../core/chance.js";
import type { GameConfig } from "../games/catalog.js";
import { spawnAgent } from "./engine-worker.js";
import type { EngineRegistry } from "./external-engines/registry.js";
import { SearchQueue } from "./search-queue.js";
import { asObject, HttpError, nonnegativeInteger } from "./errors.js";

function readRequest(body: Record<string, unknown>, models: ModelLibrary): SearchRequest {
  const config = asObject(body.config);
  const { line, prefix } = body;
  if (typeof config.game !== "string" || !Array.isArray(line) || !Array.isArray(prefix)
    || prefix.some(i => !Number.isSafeInteger(i) || i < 0) || "checkpoint" in body) {
    throw new HttpError(400, "Invalid analysis request.");
  }
  const actor = nonnegativeInteger(body.actor, "acting seat");
  const ms = body.timeMs === undefined ? undefined : nonnegativeInteger(body.timeMs, "time allowance");
  const settings = readEngine(body.settings, "server");
  return {
    root: { match: randomUUID(), revision: 0, actor, node: line.length, prefix },
    config: config as unknown as GameConfig, settings, line, seed: uniformIndex(2 ** 32), includeOwnership: true,
    checkpoint: checkpointFor(models.get(config.game), engineCheckpointId(settings)),
    stopAt: ms === undefined ? undefined : Date.now() + ms,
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
    this.agent = spawnAgent(engines, "review");
    const checkpoints = Object.fromEntries(Array.from(models, ([game, files]) =>
      [game, files.map(publicInfo)]));
    this.info = { version: randomUUID(), checkpoints, engines: engines.catalog };
  }

  async search(body: Record<string, unknown>, signal: AbortSignal) {
    if (this.queue.size >= 8) throw new HttpError(429, "Server analysis is busy. Try again shortly.");
    try {
      const request = readRequest(body, this.models);
      return await this.queue.run(signal, async () => {
        if (!this.closed) return this.agent.search(request);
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
