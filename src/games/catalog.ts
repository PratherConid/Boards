import { GameTree, type TreeRecord } from "../core/game-tree.js";
import { actionVersion } from "../core/move.js";
import { amazonsRules } from "./amazons/rules.js";
import { chessRules } from "./chess/rules.js";
import type { ChessVariant } from "./chess/castling.js";
import type { ChessDimensions } from "./chess/position.js";
import { checkersRules, type CheckersVariant } from "./checkers/rules.js";
import { gomokuRules, type GomokuVariant } from "./gomoku/rules.js";
import type { DotsConfig } from "./dots/board.js";
import { dotsRules } from "./dots/rules.js";
import { goRules } from "./go/rules.js";
import type { GoConfig } from "./go/config.js";
import { hexRules } from "./hex/rules.js";
import { othelloRules } from "./othello/rules.js";
import { quantumRules } from "./quantum/rules.js";

export type GameConfig = {
  readonly game: "chess";
  readonly fen?: string;
  readonly dimensions?: ChessDimensions;
  readonly variant?: ChessVariant;
  readonly number?: number;
}
  | { readonly game: "go"; readonly rules: GoConfig }
  | { readonly game: "othello" }
  | { readonly game: "amazons" }
  | { readonly game: "checkers"; readonly variant?: CheckersVariant }
  | { readonly game: "gomoku"; readonly variant?: GomokuVariant; readonly size?: number }
  | { readonly game: "hex"; readonly size?: number; readonly swap?: boolean }
  | ({ readonly game: "dots" } & DotsConfig)
  | { readonly game: "quantum-go"; readonly size?: number; readonly maxWorlds?: number };

export function openGame(config: GameConfig, tree?: TreeRecord) {
  if (config.game === "chess") return new GameTree(chessRules(config.fen, config.dimensions, config), tree);
  if (config.game === "go") return new GameTree(goRules(config.rules), tree);
  if (config.game === "amazons") return new GameTree(amazonsRules(), tree);
  if (config.game === "othello") return new GameTree(othelloRules(), tree);
  if (config.game === "checkers") return new GameTree(checkersRules(undefined, 1, config.variant), tree);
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
