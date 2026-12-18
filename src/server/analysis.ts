import { checkpointFor, publicInfo } from "../ai/evaluators.js";
import type { ModelLibrary } from "../ai/model-library.js";
import { randomUUID } from "node:crypto";
import { engineCheckpointId, readEngine } from "../ai/settings.js";
import type { SearchRequest } from "../ai/protocol.js";
import type { ServerInfo } from "../ai/remote.js";
import { uniformIndex } from "../core/chance.js";
import type { GameConfig } from "../games/catalog.js";
import { spawnAgent } from "./agents.js";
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
  private readonly agent = spawnAgent(new URL("./analysis-worker.js", import.meta.url));
  private tail = Promise.resolve();
  private queued = 0;
  private closed = false;
  readonly info: ServerInfo;

  constructor(private readonly models: ModelLibrary = new Map()) {
    const checkpoints = Object.fromEntries(Array.from(models, ([game, files]) =>
      [game, files.map(publicInfo)]));
    this.info = { version: randomUUID(), checkpoints };
  }

  async search(body: Record<string, unknown>, cancelled: () => boolean) {
    if (this.queued >= 8) throw new HttpError(429, "Server analysis is busy. Try again shortly.");
    let request;
    try {
      request = readRequest(body, this.models);
    } catch (error) {
      throw new HttpError(400, (error as Error).message);
    }
    this.queued++;
    const previous = this.tail;
    let release!: () => void;
    this.tail = new Promise<void>(resolve => { release = resolve; });
    try {
      await previous;
      if (this.closed || cancelled()) return;
      return await this.agent.search(request);
    } catch (error) {
      throw new HttpError(400, (error as Error).message);
    } finally {
      this.queued--;
      release();
    }
  }

  close() {
    this.closed = true;
    this.agent.stop();
  }
}
