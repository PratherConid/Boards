import type { EvaluatorInfo } from "../core/rules.js";
import type { AvailableEvaluator, Checkpoint, CheckpointInfo } from "./types.js";

export function publicInfo({ id, name, encoder, game, keys }: CheckpointInfo): CheckpointInfo {
  return { id, name, encoder, game, keys };
}

/** Discovery only sees the registered keys and the installed model metadata.
 * Every seed of the same board program has the same choices. */
export function availableEvaluators(entries: readonly EvaluatorInfo[], files: readonly CheckpointInfo[] = []): AvailableEvaluator[] {
  return entries.map(entry => ({
    ...entry,
    checkpoints: files.filter(file => entry.key && entry.encoder === file.encoder && file.keys.includes(entry.key)).map(publicInfo),
  }));
}

export function checkpointFor(files: readonly Checkpoint[] | undefined, id: string | undefined) {
  if (id === undefined) return;
  const file = files?.find(file => file.id === id);
  if (!file) throw new Error("The selected checkpoint is unavailable.");
  return file;
}
