import type { EngineSettings } from "./protocol.js";
import type { EvaluatorInfo } from "../core/rules.js";

export interface CheckpointInfo {
  readonly id: string;
  readonly encoder: string;
}

export interface Checkpoint extends CheckpointInfo {
  readonly weights: object;
}

export interface Selection {
  readonly evaluator: string;
  readonly checkpointId?: string;
}

export interface AvailableEvaluator extends EvaluatorInfo {
  readonly checkpoints: readonly CheckpointInfo[];
}

/** Descriptors originate in this game's Rust instance. Hosts contribute only
 * checkpoint names and encoder IDs, never new implementations. */
export function availableEvaluators(registry: readonly EvaluatorInfo[], files: readonly CheckpointInfo[] = []) {
  return registry.flatMap(entry => {
    const checkpoints = entry.encoder
      ? files.filter(file => file.encoder === entry.encoder).map(({ id, encoder }) => ({ id, encoder })) : [];
    return entry.encoder && !checkpoints.length ? [] : [{ ...entry, checkpoints }];
  });
}

export function preferred(entries: readonly AvailableEvaluator[]): Selection {
  const entry = entries.find(e => e.encoder) ?? entries[0];
  return { evaluator: entry.id, checkpointId: entry.checkpoints[0]?.id };
}

export function supports(entries: readonly AvailableEvaluator[], selection: Selection): boolean {
  const entry = entries.find(e => e.id === selection.evaluator);
  if (!entry) return false;
  return entry.encoder ? entry.checkpoints.some(file => file.id === selection.checkpointId)
    : selection.checkpointId === undefined;
}

export function checkpointFor(files: readonly Checkpoint[] | undefined, settings: Selection) {
  if (settings.checkpointId === undefined) return;
  const file = files?.find(file => file.id === settings.checkpointId);
  if (!file) throw new Error("The selected checkpoint is unavailable.");
  return file.weights;
}

export function describeEngine(registry: readonly EvaluatorInfo[], settings: EngineSettings) {
  const entry = registry.find(e => e.id === settings.evaluator);
  const name = entry?.label ?? settings.evaluator;
  if (entry?.direct) return name;
  const file = settings.checkpointId ? " / " + settings.checkpointId : "";
  return `${name}${file} · ${settings.visits} visits · T ${settings.temperature}`;
}

export function describeEvaluator(selection: Selection) {
  return selection.evaluator + (selection.checkpointId ? " / " + selection.checkpointId : "");
}
