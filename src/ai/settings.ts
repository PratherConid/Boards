import { recordKey } from "../core/record.js";
import type { EvaluatorInfo } from "../core/rules.js";
import type { AlgorithmCapabilities } from "./capabilities.js";
import type { ExternalId } from "./external.js";
import { describeExternal, externalAlgorithm, externalIssue, isExternalEngine } from "./external-settings.js";
import { readSearchUtility } from "../games/go/search-utility.js";
import { readPuct } from "./puct.js";
import type {
  AlgorithmId, AvailableEvaluator, EngineHost, EngineOptions, EngineSettings, EngineStatus, ExternalEngines,
  PlayerOptions, SamplingId, Selection,
} from "./types.js";

type Input = Record<string, unknown>;
type GameAlgorithms = { readonly id: string; readonly samplers: readonly string[] };

function sampler<Id extends SamplingId>(algorithm: Id, label: string) {
  return {
    label,
    capabilities: (): AlgorithmCapabilities => ({ preview: "sample", continuous: false, settings: {} }),
    available: (game: GameAlgorithms) => game.samplers.includes(algorithm),
    read(input: Input) {
      if (Object.keys(input).some(key => key !== "algorithm")) {
        throw new Error("A sampling algorithm takes no search settings.");
      }
      return { algorithm };
    },
  };
}

type Algorithms = {
  [Id in AlgorithmId]: {
    label: string;
    capabilities(engines?: ExternalEngines, selection?: EngineSettings<Id>): AlgorithmCapabilities;
    available(game: GameAlgorithms, host: EngineHost): boolean;
    read(input: Input, host: EngineHost, available?: EngineOptions): EngineSettings<Id>;
  };
};

export const algorithms: Algorithms = {
  mcts: {
    label: "MCTS", available: () => true, read: readMcts,
    capabilities: () => ({ preview: "analysis", continuous: false, settings: { visits: true, temperature: true, puct: true } }),
  },
  random: sampler("random", "Random"),
  "random-no-eye-fill": sampler("random-no-eye-fill", "Random no-eye-fill"),
  gtp: externalAlgorithm("gtp"),
  uci: externalAlgorithm("uci"),
};

export function algorithmCapabilities<Id extends AlgorithmId>(settings: EngineSettings<Id>, engines?: ExternalEngines) {
  const id: Id = settings.algorithm;
  return algorithms[id].capabilities(engines, settings);
}

export function availableAlgorithms(game: GameAlgorithms, host: EngineHost): AlgorithmId[] {
  return (Object.keys(algorithms) as AlgorithmId[]).filter(id => algorithms[id].available(game, host));
}

export const defaultAlgorithm = "mcts" as const;
export const defaultVisits = 96;

export function mctsVisitLimit(host: EngineHost) {
  return host === "server" ? 512 : 100_000;
}

/** Validate at the input boundary. The executing host sets its own limits. */
export function readEngine(input: unknown, host: EngineHost, available?: EngineOptions): EngineSettings {
  const data = (input ?? {}) as Input;
  if (typeof data.algorithm !== "string" || !Object.hasOwn(algorithms, data.algorithm)) {
    throw new Error("Unknown AI algorithm.");
  }
  return algorithms[data.algorithm as AlgorithmId].read(data, host, available);
}

function readPlayerOptions(input: unknown, control?: EngineOptions["searchControl"]): PlayerOptions | undefined {
  if (input === undefined) return;
  if (!input || typeof input !== "object" || Array.isArray(input)
    || Object.keys(input).some(key => key !== "puct" && key !== "utility")) {
    throw new Error("Invalid player search settings.");
  }
  const puct = readPuct((input as Input).puct);
  const utility = readSearchUtility((input as Input).utility, control);
  if (puct || utility) return { ...(puct && { puct }), ...(utility && { utility }) };
}

function readMcts(settings: Input, host: EngineHost, available?: EngineOptions): EngineSettings<"mcts"> {
  const { visits, evaluator, checkpointId, temperature = 0 } = settings;
  const maxVisits = mctsVisitLimit(host);
  if (typeof visits !== "number" || !Number.isSafeInteger(visits) || visits < 1 || visits > maxVisits) {
    throw new Error(`Choose a search budget of 1 to ${maxVisits} visits.`);
  }
  if (typeof evaluator !== "string" || !evaluator || (checkpointId !== undefined && (typeof checkpointId !== "string" || !checkpointId))
      || (available && !supports(available.evaluators, { evaluator, checkpointId }))) {
    throw new Error("The selected evaluator is unavailable for this game.");
  }
  if (typeof temperature !== "number" || !Number.isFinite(temperature) || temperature < 0) {
    throw new Error("Temperature must be a finite nonnegative number.");
  }
  const search = readPlayerOptions(settings.search, available?.searchControl);
  return { algorithm: "mcts", visits, evaluator, ...(checkpointId && { checkpointId }), temperature, ...(search && { search }) };
}

/** Only algorithms that use Boards models participate in checkpoint transfer. */
export function engineCheckpointId(settings: EngineSettings) {
  return settings.algorithm === "mcts" ? settings.checkpointId : undefined;
}

/** The game registry requires its first evaluator to work without a checkpoint. */
export function defaultEvaluator(entries: readonly EvaluatorInfo[]) {
  return entries[0].id;
}

function supports(entries: readonly AvailableEvaluator[], selection: Selection): boolean {
  const entry = entries.find(e => e.id === selection.evaluator);
  if (!entry) return false;
  return entry.encoder ? entry.checkpoints.some(file => file.id === selection.checkpointId)
    : selection.checkpointId === undefined;
}

export function builtInSearch(evaluators: readonly EvaluatorInfo[], visits = defaultVisits, temperature = 0): EngineSettings<"mcts"> {
  return { algorithm: "mcts", evaluator: defaultEvaluator(evaluators), visits, temperature };
}

/** Only external seats can retry a failed turn with native search. */
export function externalFallback(evaluators: readonly EvaluatorInfo[], engine: EngineSettings<ExternalId>) {
  return builtInSearch(evaluators, "visits" in engine ? engine.visits : undefined);
}

/** Preserve the requested online seat even while its resources are unavailable. */
export function effectiveEngine(engine: EngineSettings, available: EngineOptions): EngineSettings {
  if (isExternalEngine(engine) && externalIssue(engine, available)) return externalFallback(available.evaluators, engine);
  if (engine.algorithm === "mcts" && !supports(available.evaluators, engine)) {
    return { ...builtInSearch(available.evaluators, engine.visits, engine.temperature),
      ...(engine.search && { search: engine.search }) };
  }
  return engine;
}

export function sameEngine(a: EngineSettings, b: EngineSettings) {
  return recordKey(a) === recordKey(b);
}

export function describeEvaluator(selection: Selection) {
  return selection.evaluator + (selection.checkpointId ? " / " + selection.checkpointId.slice(0, 8) : "");
}

function engineLabel(registry: readonly EvaluatorInfo[], settings: EngineSettings, installed?: ExternalEngines) {
  const algorithm = algorithms[settings.algorithm]?.label ?? "Unknown AI algorithm";
  if (isExternalEngine(settings)) return `${algorithm} · ${describeExternal(settings, installed)}`;
  if (settings.algorithm !== "mcts") return algorithm;
  const entry = registry.find(e => e.id === settings.evaluator);
  const name = entry?.label ?? settings.evaluator;
  const file = settings.checkpointId ? " / " + settings.checkpointId.slice(0, 8) : "";
  return `${algorithm} · ${name}${file} · ${settings.visits} visits · T ${settings.temperature}`;
}

export function describeEngine(registry: readonly EvaluatorInfo[], settings: EngineStatus, installed?: ExternalEngines) {
  const description = engineLabel(registry, settings, installed);
  if (settings.fallbackFor) {
    return `${description} (temporary, ${engineLabel(registry, settings.fallbackFor, installed)} unavailable)`;
  }
  const n = settings.fallbackTurns;
  return n ? `${description} (${n} turn${n === 1 ? "" : "s"} played by a fallback)` : description;
}
