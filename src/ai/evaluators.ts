import type { OpenGame } from "../games/catalog.js";
import type { AvailableEvaluator, Checkpoint, CheckpointInfo } from "./types.js";

export function publicInfo({ id, name, target }: CheckpointInfo): CheckpointInfo {
  return { id, name, target };
}

/** Send only public metadata. Rust uses the same game-specific matcher when
 * opening a model for analysis or a player. */
export function availableEvaluators(game: OpenGame, files: readonly CheckpointInfo[] = []): AvailableEvaluator[] {
  return game.info.evaluators.map(entry => {
    if (!entry.encoder || !files.length) return { ...entry, checkpoints: [] };
    const matches = game.matchModels(entry.id, files.map(file => file.target));
    return { ...entry, checkpoints: files.filter((_, i) => matches[i]).map(publicInfo) };
  });
}

export function checkpointFor(files: readonly Checkpoint[] | undefined, id: string | undefined) {
  if (id === undefined) return;
  const file = files?.find(file => file.id === id);
  if (!file) throw new Error("The selected checkpoint is unavailable.");
  return file;
}
