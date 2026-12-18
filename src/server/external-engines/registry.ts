import type { ServerInfo } from "../../ai/remote.js";
import type { ExternalEngines } from "../../ai/types.js";
import type { GtpEngineInfo } from "../../games/go/gtp/settings.js";
import type { GtpTurn } from "../../games/go/gtp/turn.js";
import { EnginePool, type EngineTask } from "./pool.js";

export interface Installation {
  readonly game: GtpTurn["game"];
  readonly algorithm: GtpTurn["settings"]["algorithm"];
  readonly info: GtpEngineInfo;
  task(turn: GtpTurn): EngineTask<string>;
}

type ByAlgorithm = Map<keyof ExternalEngines, Map<string, Installation>>;
type PublicLists = Partial<Record<keyof ExternalEngines, GtpEngineInfo[]>>;

/** Only the parent server owns launch capabilities. Workers get a turn
 * channel and browsers see the public projection, keyed by game and algorithm. */
export class EngineRegistry {
  private readonly installed = new Map<string, ByAlgorithm>();
  private readonly pool = new EnginePool();
  readonly catalog: ServerInfo["engines"];

  constructor(installations: readonly Installation[] = []) {
    const catalog: Record<string, PublicLists> = {};
    for (const installation of installations) {
      const { game, algorithm, info } = installation;
      const algorithms: ByAlgorithm = this.installed.get(game) ?? new Map();
      const engines = algorithms.get(algorithm) ?? new Map<string, Installation>();
      if (engines.has(info.id)) {
        console.warn(`Skipping duplicate ${game} ${algorithm} engine ID ${info.id}.`);
        continue;
      }
      engines.set(info.id, installation);
      algorithms.set(algorithm, engines);
      this.installed.set(game, algorithms);
      const lists = catalog[game] ??= {};
      (lists[algorithm] ??= []).push(info);
    }
    this.catalog = catalog;
  }

  run(turn: GtpTurn, signal: AbortSignal) {
    const { engineId, algorithm, modelId } = turn.settings;
    const engine = this.installed.get(turn.game)?.get(algorithm)?.get(engineId);
    if (!engine?.info.models.some(model => model.id === modelId)) {
      throw new Error("The requested GTP engine or model is unavailable.");
    }
    // Include queue time, startup and replay. Allow a short interval for the
    // final reply to reach the server after the engine's soft search budget.
    const deadline = Math.min(Date.now() + 120_000, (turn.stopAt ?? Infinity) + 250);
    return this.pool.run(engine.task(turn), signal, deadline);
  }

  close() { return this.pool.close(); }
}
