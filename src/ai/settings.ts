import { recordKey } from "../core/record-key.js";
import type { EvaluatorInfo } from "../core/rules.js";
import type { AlgorithmId, AvailableEvaluator, EngineHost, EngineSettings, EngineStatus, SamplingId, Selection } from "./types.js";

type Input = Record<string, unknown>;

function sampler<Id extends SamplingId>(algorithm: Id, label: string) {
  return {
    label,
    read(input: Input) {
      if (Object.keys(input).some(key => key !== "algorithm")) {
        throw new Error("A sampling algorithm takes no search settings.");
      }
      return { algorithm };
    },
  };
}

export const algorithms = {
  mcts: { label: "MCTS", read: readMcts },
  random: sampler("random", "Random"),
  "random-no-eye-fill": sampler("random-no-eye-fill", "Random no-eye-fill"),
} satisfies {
  [Id in AlgorithmId]: {
    label: string;
    read(input: Input, host: EngineHost, available?: readonly AvailableEvaluator[]): EngineSettings<Id>;
  };
};

export function availableAlgorithms(game: { readonly samplers: readonly string[] }): AlgorithmId[] {
  return (Object.keys(algorithms) as AlgorithmId[]).filter(id => id === "mcts" || game.samplers.includes(id));
}

export const defaultAlgorithm = "mcts" as const;
export const defaultVisits = 96;

export function mctsVisitLimit(host: EngineHost) {
  return host === "server" ? 512 : 100_000;
}

/** Validate at the input boundary. The executing host sets its own limits. */
export function readEngine(input: unknown, host: EngineHost, available?: readonly AvailableEvaluator[]): EngineSettings {
  const data = (input ?? {}) as Input;
  if (typeof data.algorithm !== "string" || !Object.hasOwn(algorithms, data.algorithm)) {
    throw new Error("Unknown AI algorithm.");
  }
  return algorithms[data.algorithm as AlgorithmId].read(data, host, available);
}

function readMcts(settings: Input, host: EngineHost, available?: readonly AvailableEvaluator[]): EngineSettings<"mcts"> {
  const { visits, evaluator, checkpointId, temperature = 0 } = settings;
  const maxVisits = mctsVisitLimit(host);
  if (typeof visits !== "number" || !Number.isSafeInteger(visits) || visits < 1 || visits > maxVisits) {
    throw new Error(`Choose a search budget of 1 to ${maxVisits} visits.`);
  }
  if (typeof evaluator !== "string" || !evaluator || (checkpointId !== undefined && (typeof checkpointId !== "string" || !checkpointId))
      || (available && !supports(available, { evaluator, checkpointId }))) {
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

export function preferred(entries: readonly AvailableEvaluator[]): Selection {
  const models = entries.filter(e => e.checkpoints.length);
  const entry = models.length === 1 && models[0].checkpoints.length === 1 ? models[0] : entries[0];
  return { evaluator: entry.id, checkpointId: entry.checkpoints[0]?.id };
}

export function supports(entries: readonly AvailableEvaluator[], selection: Selection): boolean {
  const entry = entries.find(e => e.id === selection.evaluator);
  if (!entry) return false;
  return entry.encoder ? entry.checkpoints.some(file => file.id === selection.checkpointId)
    : selection.checkpointId === undefined;
}

/** A missing model changes the effective evaluator only. Keep the requested seat intact. */
export function effectiveEngine(engine: EngineSettings, available: readonly AvailableEvaluator[]): EngineSettings {
  if (engine.algorithm !== "mcts" || supports(available, engine)) return engine;
  return { algorithm: engine.algorithm, evaluator: available[0].id, visits: engine.visits, temperature: engine.temperature };
}

export function sameEngine(a: EngineSettings, b: EngineSettings) {
  return recordKey(a) === recordKey(b);
}

export function describeEvaluator(selection: Selection) {
  return selection.evaluator + (selection.checkpointId ? " / " + selection.checkpointId.slice(0, 8) : "");
}

export function describeEngine(registry: readonly EvaluatorInfo[], settings: EngineStatus) {
  const algorithm = algorithms[settings.algorithm]?.label ?? "Unknown AI algorithm";
  if (settings.algorithm !== "mcts") return algorithm;
  const entry = registry.find(e => e.id === settings.evaluator);
  const name = entry?.label ?? settings.evaluator;
  const file = settings.checkpointId ? " / " + settings.checkpointId.slice(0, 8) : "";
  const description = `${algorithm} · ${name}${file} · ${settings.visits} visits · T ${settings.temperature}`;
  if (settings.fallbackFor?.algorithm === "mcts") {
    return `${description} (temporary, ${describeEvaluator(settings.fallbackFor)} unavailable)`;
  }
  const n = settings.fallbackTurns;
  return n ? `${description} (${n} turn${n === 1 ? "" : "s"} played by a fallback)` : description;
}
