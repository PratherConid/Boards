import type { OpenGame } from "../games/catalog.js";
import type { EngineReport, Evaluation } from "./protocol.js";
import type { EngineHost, EngineSettings } from "./types.js";
import { recordKey } from "../core/record.js";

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

/** A review at the same prefix is independent of the play temperature. */
function keyOf({ node, prefix, settings, host, serverVersion }: AnalysisKey) {
  const identity = settings.algorithm === "mcts" ? { ...settings, temperature: undefined } : settings;
  return recordKey([node, prefix, host, serverVersion, identity]);
}

interface Entry {
  report: Evaluation;
  size: number;
}

export class AnalysisCache {
  private readonly games = new WeakMap<OpenGame, { size: number; entries: Map<string, Entry> }>();

  get(key: AnalysisKey) {
    const entries = this.games.get(key.game)?.entries;
    const name = keyOf(key);
    const item = entries?.get(name);
    if (!entries || !item) return;
    entries.delete(name);
    entries.set(name, item);
    return item.report;
  }

  put(key: AnalysisKey, { evaluation: report }: EngineReport) {
    if (!report) return;
    // A timed play can end before the requested review budget.
    if ("actions" in report && key.settings.algorithm === "mcts" && report.visits < key.settings.visits) return;
    const name = keyOf(key);
    const size = (report.ownership?.points.length ?? 0) + ("actions" in report
      ? report.values.length + (report.scores?.length ?? 0)
        + report.actions.reduce((n, a) => n + (a.values?.length ?? 0) + (a.scores?.length ?? 0) + 1, 0)
      : report.candidates.reduce((n, c) => n + c.selections.length + (c.pv?.length ?? 0) + 1, 0));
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
