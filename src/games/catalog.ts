import type { TreeRecord } from "../core/game-tree.js";
import { actionVersion } from "../core/move.js";
import { prepareGame, type GameConfig, type OpenGame } from "./definition.js";

export { gameConfigKey, prepareGame, type GameConfig, type OpenGame } from "./definition.js";

export function openGame(config: GameConfig, tree?: TreeRecord): OpenGame {
  const { game } = prepareGame(config);
  if (tree) game.synchronize(tree);
  return game;
}

export interface SavedGame {
  readonly version: 1;
  readonly title: string;
  readonly config: GameConfig;
  readonly tree: TreeRecord;
  readonly head: number;
  readonly rulesVersion?: number;
  readonly actionVersion?: number;
}

export function validateVersions(game: OpenGame, saved: Pick<SavedGame, "rulesVersion" | "actionVersion">): void {
  const rules = saved.rulesVersion === undefined ? 1 : saved.rulesVersion;
  const actions = saved.actionVersion === undefined ? 1 : saved.actionVersion;
  if (rules !== game.info.version) throw new Error("This record uses an unsupported rules version.");
  if (actions !== actionVersion) throw new Error("This record uses an unsupported action version.");
}

export function restoreGame(save: SavedGame): OpenGame {
  const game = openGame(save.config);
  restoreGameState(game, save);
  return game;
}

export function restoreGameState(game: OpenGame, save: Omit<SavedGame, "title" | "config">): void {
  if (save.version !== 1 || !Array.isArray(save.tree?.nodes)) throw new Error("Unknown game record format.");
  validateVersions(game, save);
  game.synchronize(save.tree);
  game.describe(save.head);
}
