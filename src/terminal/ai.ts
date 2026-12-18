import { basename } from "node:path";
import { availableEvaluators, checkpointFor, describeEvaluator, incompatibility, preferred } from "../ai/evaluators.js";
import type { Checkpoint, Selection } from "../ai/types.js";
import { readFile } from "node:fs/promises";
import { SearchAgent } from "../ai/agent.js";
import { AnalysisCache, type AnalysisKey } from "../ai/cache.js";
import { readCheckpoint } from "../ai/checkpoint.js";
import { loadModels } from "../ai/node-models.js";
import { defaultVisits } from "../ai/settings.js";
import { engineMove, requestSearch } from "../match/engine.js";
import type { MatchSession } from "../match/session.js";

export class TerminalAI {
  private readonly engine = new SearchAgent();
  private readonly cache = new AnalysisCache();
  private readonly models = loadModels();
  private choice?: { selection: Selection; model?: Checkpoint };
  temperature = 0;

  private options(session: MatchSession) {
    return availableEvaluators(session.game.info, this.models.get(session.config.game));
  }

  list(session: MatchSession) {
    return this.options(session).flatMap(e => e.encoder
      ? e.checkpoints.map(c => `${e.id}=${c.name} (${e.label} · ${c.id.slice(0, 8)})`) : [`${e.id} (${e.label})`]).join("\n");
  }

  private defaultChoice(session: MatchSession) {
    const selection = preferred(this.options(session));
    return { selection, model: checkpointFor(this.models.get(session.config.game), selection) };
  }

  async select(name: string, session: MatchSession) {
    if (name === "default") this.choice = undefined;
    else if (name.toLowerCase().endsWith(".onnx")) {
      const file = readCheckpoint(await readFile(name), basename(name));
      const selection = preferred(availableEvaluators(session.game.info, [file]));
      if (!selection.checkpointId) throw new Error(incompatibility(session.game.info, file) ?? "This model does not match the current game and rules.");
      this.choice = { selection, model: file };
    } else {
      const split = name.indexOf("=");
      const id = split < 0 ? name : name.slice(0, split);
      const entry = this.options(session).find(e => e.id === id);
      if (!entry) throw new Error("Unknown evaluator. Use model list to see available choices.");
      const requested = name.slice(split + 1);
      const files = split < 0 ? entry.checkpoints : entry.checkpoints.filter(c => c.id === requested || c.name === requested);
      if (files.length > 1) throw new Error("Several models match. Choose a model from model list.");
      if (!files.length && split >= 0) throw new Error("The selected checkpoint is unavailable for this evaluator.");
      const selection = { evaluator: id, checkpointId: files[0]?.id };
      this.choice = { selection, model: checkpointFor(this.models.get(session.config.game), selection) };
    }
    return describeEvaluator((this.choice ?? this.defaultChoice(session)).selection);
  }

  private async search(session: MatchSession, node: number, prefix: number[], visits: number | undefined, play: boolean) {
    const { selection, model } = this.choice ?? this.defaultChoice(session);
    const settings = { ...selection, temperature: this.temperature, visits: visits ?? defaultVisits };
    const key: AnalysisKey = { host: "terminal", game: session.game, node, prefix, settings, model };
    const cached = this.cache.get(key);
    if (cached) return { report: cached, cached: true };
    const request = requestSearch("terminal", session, node, settings, prefix, play ? Date.now() : undefined);
    const report = await this.engine.search({ ...request, checkpoint: model });
    this.cache.put(key, report);
    return { report, cached: false };
  }

  async move(session: MatchSession, node: number, prefix: number[], visits?: number) {
    return engineMove((await this.search(session, node, prefix, visits, true)).report, this.temperature);
  }

  async analyze(session: MatchSession, node: number, prefix: number[], visits?: number) {
    const { report, cached } = await this.search(session, node, prefix, visits, false);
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
