import { GameTree, type TreeRecord } from "../core/game-tree.js";
import { actionVersion } from "../core/move.js";
import { engineRules } from "../engine/adapter.js";
import type { GameDefinition, GameId, GameRequest } from "./definition.js";

export type { GameDefinition, GameId, GameRequest } from "./definition.js";
export { recordKey as gameConfigKey } from "../core/record.js";

export function openGame<K extends GameId>(config: GameRequest<K>) {
  if (!config || typeof config !== "object" || Array.isArray(config)) throw new Error("Invalid game configuration.");
  return new GameTree(engineRules<K>(config));
}

export type OpenGame = ReturnType<typeof openGame>;

export interface SavedGame {
  readonly version: 1;
  /** Shared by revisions and copies of one tree. External formats can omit it. */
  readonly lineage?: string;
  readonly title: string;
  readonly config: GameDefinition;
  readonly tree: TreeRecord;
  readonly head: number;
  readonly rulesVersion: number;
  readonly actionVersion: number;
}

export function gameRecordHeader(game: OpenGame, title: string, head: number): Omit<SavedGame, "tree"> {
  return { version: 1, title, config: game.config, head, rulesVersion: game.info.version, actionVersion };
}

export function validateVersions(game: OpenGame, saved: Pick<SavedGame, "rulesVersion" | "actionVersion">): void {
  if (saved.rulesVersion !== game.info.version) throw new Error("This record uses an unsupported rules version.");
  if (saved.actionVersion !== actionVersion) throw new Error("This record uses an unsupported action version.");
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
