import { readFile } from "node:fs/promises";
import { SearchAgent } from "../ai/agent.js";
import { AnalysisCache, type AnalysisKey } from "../ai/cache.js";
import { readCheckpoint } from "../ai/checkpoint.js";
import { loadModels } from "../ai/node-models.js";
import { defaultEngine, engineMove, requestSearch } from "../ai/protocol.js";
import type { MatchSession } from "../match/session.js";

export class TerminalAI {
  private readonly engine = new SearchAgent();
  private readonly cache = new AnalysisCache();
  private readonly models = loadModels();
  private model: "heuristic" | object | undefined;
  temperature = 0;

  async select(path: string, session: MatchSession) {
    this.model = path === "default" ? undefined : path === "heuristic" ? path
      : readCheckpoint(await readFile(path, "utf8"), session.config);
    if (path !== "default") return path;
    return this.models.has(session.config.game) ? "neural" : "heuristic";
  }

  private search(session: MatchSession, node: number, prefix: number[], visits: number | undefined, play: boolean) {
    const model = this.model === "heuristic" ? undefined : this.model ?? this.models.get(session.config.game);
    const base = defaultEngine(Boolean(model));
    const settings = { ...base, temperature: this.temperature, visits: visits ?? base.visits };
    const key: AnalysisKey = { host: "terminal", game: session.game, node, prefix, settings, model };
    const cached = this.cache.get(key);
    if (cached) return { report: cached, cached: true };
    const request = requestSearch("terminal", session, node, settings, prefix, play ? Date.now() : undefined);
    const report = this.engine.search({ ...request, checkpoint: model });
    this.cache.put(key, report);
    return { report, cached: false };
  }

  move(session: MatchSession, node: number, prefix: number[], visits?: number) {
    return engineMove(this.search(session, node, prefix, visits, true).report, this.temperature);
  }

  analyze(session: MatchSession, node: number, prefix: number[], visits?: number) {
    const { report, cached } = this.search(session, node, prefix, visits, false);
    const { game } = session;
    const actor = game.actor(node)!;
    console.log(`${report.visits} visits · ${report.reusedVisits} reused` + (cached ? " · cached" : ""));
    console.log(report.values.map((value, seat) => game.info.seats[seat] + " " + value.toFixed(3)).join(" · "));
    if (report.recovery) console.log("After repeated retries the AI will play " + report.recovery.label);
    if (report.line.length > 1) console.log("Suggested line   " + report.line.map(step => step.label).join(" → "));
    for (const c of report.candidates.slice(0, 10)) {
      console.log(`${c.label} · ${c.visits} visits · ${c.values[actor].toFixed(3)}`);
    }
  }
}
