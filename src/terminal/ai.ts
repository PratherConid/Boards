import { basename } from "node:path";
import { availableEvaluators, checkpointFor, incompatibility } from "../ai/evaluators.js";
import type { AlgorithmId, Checkpoint, EngineSettings, Selection } from "../ai/types.js";
import { readFile } from "node:fs/promises";
import { nativeAgent } from "../ai/native.js";
import { engineMove } from "../ai/decision.js";
import { describeChoice } from "../ai/protocol.js";
import { AnalysisCache, type AnalysisKey } from "../ai/cache.js";
import { readCheckpoint } from "../ai/checkpoint.js";
import { loadModels } from "../ai/node-models.js";
import { algorithms, availableAlgorithms, defaultAlgorithm, defaultVisits, describeEvaluator, preferred } from "../ai/settings.js";
import { requestSearch } from "../match/engine.js";
import type { MatchSession } from "../match/session.js";

export class TerminalAI {
  private readonly engine = nativeAgent();
  private readonly cache = new AnalysisCache();
  private readonly models = loadModels();
  private choice?: { selection: Selection; model?: Checkpoint };
  private algorithm: AlgorithmId = defaultAlgorithm;
  private temperature = 0;

  selectAlgorithm(name: string, session: MatchSession) {
    const options = availableAlgorithms(session.game.info);
    if (name === "list") return options.map(id => `${id} (${algorithms[id].label})`).join("\n");
    const selected = options.find(id => id === name);
    if (!selected) throw new Error("Use algorithm list to see available algorithms.");
    this.algorithm = selected;
    return "Algorithm set to " + algorithms[selected].label;
  }

  setTemperature(value: number) {
    if (this.algorithm !== "mcts") throw new Error("This algorithm does not use temperature.");
    this.temperature = value;
  }

  private options(session: MatchSession) {
    return availableEvaluators(session.game.info, this.models.get(session.config.game));
  }

  list(session: MatchSession) {
    return this.options(session).flatMap(e => e.encoder
      ? e.checkpoints.map(c => `${e.id}=${c.name} (${e.label} · ${c.id.slice(0, 8)})`) : [`${e.id} (${e.label})`]).join("\n");
  }

  private defaultChoice(session: MatchSession) {
    const selection = preferred(this.options(session));
    return { selection, model: checkpointFor(this.models.get(session.config.game), selection.checkpointId) };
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
      this.choice = { selection, model: checkpointFor(this.models.get(session.config.game), selection.checkpointId) };
    }
    this.algorithm = defaultAlgorithm;
    return describeEvaluator((this.choice ?? this.defaultChoice(session)).selection);
  }

  private optionsForMove(session: MatchSession, visits?: number): { settings: EngineSettings; model?: Checkpoint } {
    const algorithm = this.algorithm;
    if (algorithm !== "mcts") {
      if (visits !== undefined) throw new Error("This algorithm does not use visits.");
      return { settings: { algorithm } };
    }
    const { selection, model } = this.choice ?? this.defaultChoice(session);
    const settings = algorithms.mcts.read({ ...selection, temperature: this.temperature, visits: visits ?? defaultVisits }, "terminal");
    return { settings, model };
  }

  private async search(session: MatchSession, node: number, prefix: number[], visits: number | undefined, play: boolean) {
    const { settings, model } = this.optionsForMove(session, visits);
    const key: AnalysisKey = { host: "terminal", game: session.game, node, prefix, settings };
    const cached = this.cache.get(key);
    if (cached) return { report: cached, cached: true, settings };
    const request = requestSearch("terminal", session, node, settings, prefix, play ? Date.now() : undefined);
    const report = await this.engine.search({ ...request, checkpoint: model });
    this.cache.put(key, report);
    return { report, cached: false, settings };
  }

  async move(session: MatchSession, node: number, prefix: number[], visits?: number) {
    const { report, settings } = await this.search(session, node, prefix, visits, true);
    return engineMove(report, settings);
  }

  async analyze(session: MatchSession, node: number, prefix: number[], visits?: number) {
    const { report, cached } = await this.search(session, node, prefix, visits, false);
    const { game } = session;
    if ("choice" in report) {
      console.log(describeChoice(report));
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
