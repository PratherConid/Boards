import type { ServerInfo } from "../../ai/remote.js";
import type { ExternalAlgorithms, ExternalId, ExternalResult, ExternalTurn, ExternalUpdate } from "../../ai/external.js";
import { EnginePool, type EngineTask } from "./pool.js";

export interface Installation<Id extends ExternalId> {
  readonly game: ExternalTurn<Id>["game"];
  readonly algorithm: Id;
  readonly info: ExternalAlgorithms[Id]["info"];
  task(turn: ExternalTurn<Id>, progress?: (update: ExternalUpdate<Id>) => void): EngineTask<ExternalResult<Id>>;
}

export type InstalledEngine = { [Id in ExternalId]: Installation<Id> }[ExternalId];
type ByAlgorithm = Map<ExternalId, Map<string, Installation<ExternalId>>>;
type PublicLists = { [Id in ExternalId]?: ExternalAlgorithms[Id]["info"][] };

function publish<Id extends ExternalId>(lists: PublicLists, { algorithm, info }: Installation<Id>) {
  const list: ExternalAlgorithms[Id]["info"][] = lists[algorithm] ??= [];
  list.push(info);
}

/** Only the parent server owns launch capabilities. Workers get a turn
 * channel and browsers see the public projection, keyed by game and algorithm. */
export class EngineRegistry {
  private readonly installed = new Map<string, ByAlgorithm>();
  private readonly pool = new EnginePool();
  readonly catalog: ServerInfo["engines"];

  constructor(installations: readonly InstalledEngine[] = []) {
    const catalog: Record<string, PublicLists> = {};
    for (const installation of installations) {
      const { game, algorithm, info } = installation;
      const algorithms: ByAlgorithm = this.installed.get(game) ?? new Map();
      const engines = algorithms.get(algorithm) ?? new Map<string, Installation<ExternalId>>();
      if (engines.has(info.id)) {
        console.warn(`Skipping duplicate ${game} ${algorithm} engine ID ${info.id}.`);
        continue;
      }
      engines.set(info.id, installation);
      algorithms.set(algorithm, engines);
      this.installed.set(game, algorithms);
      publish(catalog[game] ??= {}, installation);
    }
    this.catalog = catalog;
  }

  run(turn: ExternalTurn, signal: AbortSignal, progress?: (update: ExternalUpdate) => void) {
    const { engineId, algorithm } = turn.settings;
    const engine = this.installed.get(turn.game)?.get(algorithm)?.get(engineId);
    if (!engine) throw new Error("The requested external engine is unavailable.");
    // Include queue time, startup and replay. Allow a short interval for the
    // final reply to reach the server after the engine's soft search budget.
    const deadline = Math.min(Date.now() + 120_000, (turn.stopAt ?? Infinity) + 250);
    return this.pool.run(engine.task(turn, progress), signal, deadline);
  }

  close() { return this.pool.close(); }
}
