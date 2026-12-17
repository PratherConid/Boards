import type { EngineStatus } from "./protocol.js";
import type { EvaluatorInfo } from "../core/rules.js";

export interface CheckpointInfo {
  readonly id: string;
  readonly name: string;
  readonly encoder: string;
  readonly game: string;
  readonly keys: readonly string[];
}

export interface Checkpoint extends CheckpointInfo {
  readonly bytes: Uint8Array;
  readonly spec: object;
}

export interface Selection {
  readonly evaluator: string;
  readonly checkpointId?: string;
}

export interface AvailableEvaluator extends EvaluatorInfo {
  readonly checkpoints: readonly CheckpointInfo[];
}

export function publicInfo({ id, name, encoder, game, keys }: CheckpointInfo): CheckpointInfo {
  return { id, name, encoder, game, keys };
}

export function checkpointLabel(file: CheckpointInfo) {
  return `${file.name} · ${file.id.slice(0, 8)}`;
}

/** Descriptors originate in this game's Rust instance. Hosts contribute only
 * checkpoint metadata. Only the game defines compatibility. */
export function availableEvaluators(registry: readonly EvaluatorInfo[], files: readonly CheckpointInfo[] = []) {
  return registry.flatMap(entry => {
    const checkpoints = files.filter(file => entry.key && entry.encoder === file.encoder && file.keys.includes(entry.key)).map(publicInfo);
    return entry.encoder && !checkpoints.length ? [] : [{ ...entry, checkpoints }];
  });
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

export function checkpointFor(files: readonly Checkpoint[] | undefined, settings: Selection) {
  if (settings.checkpointId === undefined) return;
  const file = files?.find(file => file.id === settings.checkpointId);
  if (!file) throw new Error("The selected checkpoint is unavailable.");
  return file;
}

export function describeEngine(registry: readonly EvaluatorInfo[], settings: EngineStatus) {
  const entry = registry.find(e => e.id === settings.evaluator);
  const name = entry?.label ?? settings.evaluator;
  const file = settings.checkpointId ? " / " + settings.checkpointId.slice(0, 8) : "";
  const description = entry?.direct ? name : `${name}${file} · ${settings.visits} visits · T ${settings.temperature}`;
  if (settings.fallbackFor) return `${description} (temporary, ${describeEvaluator(settings.fallbackFor)} unavailable)`;
  const n = settings.fallbackTurns;
  return n ? `${description} (${n} turn${n === 1 ? "" : "s"} played by a fallback)` : description;
}

export function describeEvaluator(selection: Selection) {
  return selection.evaluator + (selection.checkpointId ? " / " + selection.checkpointId.slice(0, 8) : "");
}
