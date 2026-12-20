import type { Checkpoint } from "./types.js";

export type ModelLibrary = ReadonlyMap<string, readonly Checkpoint[]>;

/** Each host owns one index. The ONNX metadata determines the game and
 * the content ID identifies copies even if the files have different names. */
export class ModelIndex {
  private readonly games = new Map<string, Checkpoint[]>();
  private readonly ids = new Set<string>();

  get byGame(): ModelLibrary { return this.games; }

  add(model: Checkpoint): boolean {
    if (this.ids.has(model.id)) return false;
    this.ids.add(model.id);
    const files = this.games.get(model.target.game);
    if (files) files.push(model);
    else this.games.set(model.target.game, [model]);
    return true;
  }
}
