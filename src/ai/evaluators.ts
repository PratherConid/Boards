import { checkEmbedding } from "#engine";
import type { BoardGraph } from "../core/board.js";
import type { EvaluatorInfo } from "../core/rules.js";
import type { AvailableEvaluator, Checkpoint, CheckpointInfo, GridSpec } from "./types.js";

interface GameInfo {
  readonly evaluators: readonly EvaluatorInfo[];
  readonly board: BoardGraph;
}

export function publicInfo({ id, name, encoder, game, keys, grid }: CheckpointInfo): CheckpointInfo {
  return { id, name, encoder, game, keys, ...(grid && { grid }) };
}

export function checkpointLabel(file: CheckpointInfo) {
  return `${file.name} · ${file.id.slice(0, 8)}`;
}

const geometryChecks = new WeakMap<BoardGraph, WeakMap<GridSpec, string | null>>();

/** Keep the weak program/rules match independent of a specific board draw.
 * Rust validates the resolved coordinates only for models that need them. */
export function incompatibility(game: GameInfo, file: CheckpointInfo): string | null {
  if (!game.evaluators.some(e => matches(e, file))) return "doesn’t match these rules or board program";
  return embeddingIssue(game.board, file.grid);
}

function embeddingIssue(board: BoardGraph, grid?: GridSpec): string | null {
  if (!grid) return null;
  let checks = geometryChecks.get(board);
  if (!checks) geometryChecks.set(board, checks = new WeakMap());
  if (!checks.has(grid)) {
    const points = board.vertices.map(v => v.position);
    checks.set(grid, checkEmbedding(JSON.stringify(grid), JSON.stringify(points)) ?? null);
  }
  return checks.get(grid) ?? null;
}

function matches(entry: EvaluatorInfo, file: CheckpointInfo) {
  return entry.key && entry.encoder === file.encoder && file.keys.includes(entry.key);
}

export function availableEvaluators(game: GameInfo, files: readonly CheckpointInfo[] = []) {
  return game.evaluators.flatMap(entry => {
    const checkpoints = files.filter(file => matches(entry, file) && !embeddingIssue(game.board, file.grid)).map(publicInfo);
    return entry.encoder && !checkpoints.length ? [] : [{ ...entry, checkpoints }];
  });
}

export function checkpointFor(files: readonly Checkpoint[] | undefined, id: string | undefined) {
  if (id === undefined) return;
  const file = files?.find(file => file.id === id);
  if (!file) throw new Error("The selected checkpoint is unavailable.");
  return file;
}
