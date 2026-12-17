import { checkEmbedding } from "#engine";
import type { BoardGraph } from "../core/board.js";
import type { EngineStatus } from "./protocol.js";
import type { EvaluatorInfo } from "../core/rules.js";

interface GridSpec {
  readonly sideLens: readonly number[];
  readonly embedScale: number;
  readonly connPx: number;
}

interface GameInfo {
  readonly evaluators: readonly EvaluatorInfo[];
  readonly board: BoardGraph;
}

export interface CheckpointInfo {
  readonly id: string;
  readonly name: string;
  readonly encoder: string;
  readonly game: string;
  readonly keys: readonly string[];
  readonly grid?: GridSpec;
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
