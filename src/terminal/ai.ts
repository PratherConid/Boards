import { basename } from "node:path";
import { availableEvaluators, checkpointFor, describeEvaluator, preferred, type Selection } from "../ai/evaluators.js";
import { readFile } from "node:fs/promises";
import { SearchAgent } from "../ai/agent.js";
import { AnalysisCache, type AnalysisKey } from "../ai/cache.js";
import { checkpointReader } from "../ai/checkpoint.js";
import { loadModels } from "../ai/node-models.js";
import { defaultVisits, engineMove, requestSearch } from "../ai/protocol.js";
import type { MatchSession } from "../match/session.js";

export class TerminalAI {
  private readonly engine = new SearchAgent();
  private readonly cache = new AnalysisCache();
  private readonly models = loadModels();
  private choice?: { selection: Selection; weights?: object };
  temperature = 0;

  private options(session: MatchSession) {
    return availableEvaluators(session.game.info.evaluators, this.models.get(session.config.game));
  }

  list(session: MatchSession) {
    return this.options(session).flatMap(e => e.encoder
      ? e.checkpoints.map(c => `${e.id}=${c.id} (${e.label})`) : [`${e.id} (${e.label})`]).join("\n");
  }

  private defaultChoice(session: MatchSession) {
    const selection = preferred(this.options(session));
    return { selection, weights: checkpointFor(this.models.get(session.config.game), selection) };
  }

  async select(name: string, session: MatchSession) {
    if (name === "default") this.choice = undefined;
    else if (name.toLowerCase().endsWith(".json")) {
      const file = checkpointReader(session.config)(await readFile(name, "utf8"), basename(name));
      const selection = preferred(availableEvaluators(session.game.info.evaluators, [file]));
      this.choice = { selection, weights: file.weights };
    } else {
      const split = name.indexOf("=");
      const id = split < 0 ? name : name.slice(0, split);
      const entry = this.options(session).find(e => e.id === id);
      if (!entry) throw new Error("Unknown evaluator. Use model list to see available choices.");
      const checkpointId = split < 0 ? entry.checkpoints[0]?.id : name.slice(split + 1);
      if (checkpointId !== undefined && !entry.checkpoints.some(c => c.id === checkpointId)) {
        throw new Error("The selected checkpoint is unavailable for this evaluator.");
      }
      const selection = { evaluator: id, checkpointId };
      this.choice = { selection, weights: checkpointFor(this.models.get(session.config.game), selection) };
    }
    return describeEvaluator((this.choice ?? this.defaultChoice(session)).selection);
  }

  private search(session: MatchSession, node: number, prefix: number[], visits: number | undefined, play: boolean) {
    const { selection, weights: model } = this.choice ?? this.defaultChoice(session);
    const settings = { ...selection, temperature: this.temperature, visits: visits ?? defaultVisits };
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
    if ("sample" in report) {
      console.log("Sampled move · " + report.sample.label);
      return;
    }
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
