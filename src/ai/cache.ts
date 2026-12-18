import type { OpenGame } from "../games/catalog.js";
import type { Analysis, EngineReport } from "./protocol.js";
import type { EngineHost, EngineSettings } from "./types.js";
import { analysisIdentity } from "./decision.js";

/** A node belongs to one immutable game tree. Revisions change on live
 * play and rewinds, but a node's path, chance events and superko do not. */
export interface AnalysisKey {
  game: OpenGame;
  node: number;
  prefix: readonly number[];
  settings: EngineSettings;
  host: EngineHost;
  serverVersion?: string;
}

function keyOf({ node, prefix, settings, host, serverVersion }: AnalysisKey, report?: Analysis) {
  const identity = analysisIdentity(settings, report);
  if (identity) return JSON.stringify([node, prefix, host, serverVersion, identity]);
}

interface Entry {
  report: Analysis;
  size: number;
}

export class AnalysisCache {
  private readonly games = new WeakMap<OpenGame, { size: number; entries: Map<string, Entry> }>();

  get(key: AnalysisKey) {
    const entries = this.games.get(key.game)?.entries;
    const name = keyOf(key);
    if (!name) return;
    const item = entries?.get(name);
    if (!entries || !item) return;
    entries.delete(name);
    entries.set(name, item);
    return item.report;
  }

  put(key: AnalysisKey, report: EngineReport) {
    // Only an analysis can be reused. A chosen move belongs to its request.
    if ("choice" in report) return;
    const name = keyOf(key, report);
    if (!name) return;
    const size = report.policy.length + (report.ownership?.points.length ?? 0)
      + report.candidates.reduce((n, c) => n + c.selections.length + c.values.length + 1, 0);
    const cache = this.games.get(key.game) ?? { size: 0, entries: new Map<string, Entry>() };
    const { entries } = cache;
    cache.size += size - (entries.get(name)?.size ?? 0);
    entries.delete(name);
    entries.set(name, { report, size });
    // Keep the latest result visible even when a single wide board fills the cache.
    while (entries.size > 128 || (entries.size > 1 && cache.size > 250_000)) {
      const oldest = entries.keys().next().value!;
      cache.size -= entries.get(oldest)!.size;
      entries.delete(oldest);
    }
    this.games.set(key.game, cache);
  }
}
