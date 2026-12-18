import { recordKey } from "../core/record-key.js";
import type { EvaluatorInfo } from "../core/rules.js";
import { gtpOperations } from "../games/go/gtp/capabilities.js";
import { hasGtpModel, readGtp } from "../games/go/gtp/settings.js";
import type {
  AlgorithmId, AvailableEvaluator, EngineHost, EngineOptions, EngineSettings, EngineStatus, ExternalEngines, SamplingId, Selection,
} from "./types.js";

type Input = Record<string, unknown>;
type GameAlgorithms = { readonly id: string; readonly samplers: readonly string[] };
export type Preview = "analysis" | "sample" | "suggestion";
interface ReviewOptions {
  readonly preview: Preview;
  readonly draft: boolean;
  readonly continuous: boolean;
}

function sampler<Id extends SamplingId>(algorithm: Id, label: string) {
  return {
    label,
    review: (): ReviewOptions => ({ preview: "sample", draft: true, continuous: false }),
    available: (game: GameAlgorithms) => game.samplers.includes(algorithm),
    read(input: Input) {
      if (Object.keys(input).some(key => key !== "algorithm")) {
        throw new Error("A sampling algorithm takes no search settings.");
      }
      return { algorithm };
    },
  };
}

export const algorithms = {
  mcts: {
    label: "MCTS", available: () => true, read: readMcts,
    review: () => ({ preview: "analysis", draft: true, continuous: false }),
  },
  random: sampler("random", "Random"),
  "random-no-eye-fill": sampler("random-no-eye-fill", "Random no-eye-fill"),
  gtp: {
    label: "GTP Engines",
    review(engines, engineId) {
      const capabilities = engines?.gtp?.find(e => e.id === engineId)?.capabilities;
      const operations = capabilities && gtpOperations(capabilities);
      return { preview: operations?.analysis ? "analysis" : "suggestion", draft: false, continuous: !!operations?.continuous };
    },
    available: (game, host) => game.id === "go" && host === "server",
    read(input, host, available) {
      if (available && !available.gtp) throw new Error("GTP engines are unavailable for this game.");
      return readGtp(input, host, available?.gtp);
    },
  },
} satisfies {
  [Id in AlgorithmId]: {
    label: string;
    review(engines?: ExternalEngines, engineId?: string): ReviewOptions;
    available(game: GameAlgorithms, host: EngineHost): boolean;
    read(input: Input, host: EngineHost, available?: EngineOptions): EngineSettings<Id>;
  };
};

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
  return { algorithm: "mcts", visits, evaluator, ...(checkpointId && { checkpointId }), temperature };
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

export function builtInSearch(evaluators: readonly EvaluatorInfo[], visits: number, temperature = 0): EngineSettings<"mcts"> {
  return { algorithm: "mcts", evaluator: defaultEvaluator(evaluators), visits, temperature };
}

/** Preserve the requested online seat even while its resources are unavailable. */
export function effectiveEngine(engine: EngineSettings, available: EngineOptions): EngineSettings {
  if (engine.algorithm === "gtp") {
    if (hasGtpModel(available.gtp, engine)) return engine;
  } else if (engine.algorithm !== "mcts" || supports(available.evaluators, engine)) return engine;
  return builtInSearch(available.evaluators, engine.visits, engine.algorithm === "mcts" ? engine.temperature : 0);
}

export function sameEngine(a: EngineSettings, b: EngineSettings) {
  return recordKey(a) === recordKey(b);
}

export function describeEvaluator(selection: Selection) {
  return selection.evaluator + (selection.checkpointId ? " / " + selection.checkpointId.slice(0, 8) : "");
}

function engineLabel(registry: readonly EvaluatorInfo[], settings: EngineSettings, installed?: ExternalEngines) {
  const algorithm = algorithms[settings.algorithm]?.label ?? "Unknown AI algorithm";
  if (settings.algorithm === "gtp") {
    const engine = installed?.gtp?.find(e => e.id === settings.engineId);
    const model = engine?.models.find(m => m.id === settings.modelId);
    const name = engine?.name ?? settings.engineId;
    const file = (model ? model.name + " · " : "") + settings.modelId.slice(0, 8);
    return `${algorithm} · ${name} / ${file} · ${settings.visits} visits`;
  }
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
