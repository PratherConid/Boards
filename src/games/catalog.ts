import { GameTree, type TreeRecord } from "../core/game-tree.js";
import { actionVersion } from "../core/move.js";
import { amazonsRules } from "./amazons/rules.js";
import { checkersRules, type CheckersGameConfig } from "./checkers/rules.js";
import { chessRules, type ChessGameConfig } from "./chess/rules.js";
import type { DotsGameConfig } from "./dots/board.js";
import { dotsRules } from "./dots/rules.js";
import type { GoGameConfig } from "./go/config.js";
import { goRules } from "./go/rules.js";
import { gomokuRules, type GomokuGameConfig } from "./gomoku/rules.js";
import { hexRules, type HexGameConfig } from "./hex/rules.js";
import { othelloRules, type OthelloGameConfig } from "./othello/rules.js";
import { quantumRules, type QuantumGoGameConfig } from "./quantum/rules.js";

export type GameConfig =
  | { readonly game: "amazons" }
  | CheckersGameConfig
  | ChessGameConfig
  | DotsGameConfig
  | GoGameConfig
  | GomokuGameConfig
  | HexGameConfig
  | OthelloGameConfig
  | QuantumGoGameConfig;

export function openGame(config: GameConfig, tree?: TreeRecord) {
  if (config.game === "chess") return new GameTree(chessRules(config.fen, config.dimensions, config), tree);
  if (config.game === "go") return new GameTree(goRules(config.rules), tree);
  if (config.game === "amazons") return new GameTree(amazonsRules(), tree);
  if (config.game === "othello") return new GameTree(othelloRules(config.dimensions), tree);
  if (config.game === "checkers") return new GameTree(checkersRules(undefined, 1, config.variant, config.dimensions), tree);
  if (config.game === "gomoku") return new GameTree(gomokuRules(config.variant, config.size), tree);
  if (config.game === "hex") return new GameTree(hexRules(config.size, config.swap), tree);
  if (config.game === "dots") return new GameTree(dotsRules(config), tree);
  if (config.game === "quantum-go") return new GameTree(quantumRules(config.size, config.maxWorlds), tree);
  throw new Error("Unknown game.");
}

export type OpenGame = ReturnType<typeof openGame>;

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
  if (save.version !== 1 || !Array.isArray(save.tree?.nodes)) throw new Error("Unknown game record format.");
  const game = openGame(save.config);
  validateVersions(game, save);
  game.synchronize(save.tree);
  game.describe(save.head);
  return game;
}
