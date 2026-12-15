import type { OpenGame } from "../games/catalog.js";
import type { Analysis, EngineReport, EngineSettings } from "./protocol.js";

/** A node belongs to one immutable game tree. Revisions change on live
 * play and rewinds, but a node's path, chance events and superko do not. */
export interface AnalysisKey {
  game: OpenGame;
  node: number;
  prefix: readonly number[];
  settings: EngineSettings;
  host: "browser" | "server" | "terminal";
  /** Local checkpoint object or server instance ID. Never serialize weights. */
  model?: object | string;
}

function keyOf({ node, prefix, settings, host }: AnalysisKey) {
  return JSON.stringify([node, prefix, host, settings.evaluator, settings.checkpointId, settings.visits, settings.temperature]);
}

interface Entry {
  report: Analysis;
  model?: object | string;
  size: number;
}

export class AnalysisCache {
  private readonly games = new WeakMap<OpenGame, { size: number; entries: Map<string, Entry> }>();

  get(key: AnalysisKey) {
    const entries = this.games.get(key.game)?.entries;
    const name = keyOf(key);
    const item = entries?.get(name);
    if (!entries || !item || item.model !== key.model) return;
    entries.delete(name);
    entries.set(name, item);
    return item.report;
  }

  put(key: AnalysisKey, report: EngineReport) {
    // Revisiting a position must draw a fresh move from a direct policy.
    if ("sample" in report) return;
    // Deadline-limited moves must not satisfy a later full-budget review.
    if (report.visits - report.reusedVisits < key.settings.visits) return;
    const size = report.policy.length + (report.ownership?.points.length ?? 0)
      + report.candidates.reduce((n, c) => n + c.selections.length + c.values.length + 1, 0);
    const cache = this.games.get(key.game) ?? { size: 0, entries: new Map<string, Entry>() };
    const { entries } = cache;
    const name = keyOf(key);
    cache.size += size - (entries.get(name)?.size ?? 0);
    entries.delete(name);
    entries.set(name, { report, model: key.model, size });
    // Keep the latest result visible even when a single wide board fills the cache.
    while (entries.size > 128 || (entries.size > 1 && cache.size > 250_000)) {
      const oldest = entries.keys().next().value!;
      cache.size -= entries.get(oldest)!.size;
      entries.delete(oldest);
    }
    this.games.set(key.game, cache);
  }
}
