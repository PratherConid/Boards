import type { BoardGraph } from "../core/board.js";
import { GameTree } from "../core/game-tree.js";
import type { MoveChoice } from "../core/move.js";
import type { Rules } from "../core/rules.js";
import { amazonsRules, type AmazonsGameConfig } from "./amazons/rules.js";
import { checkersRules, type CheckersGameConfig } from "./checkers/rules.js";
import { chessRules, type ChessGameConfig } from "./chess/rules.js";
import { resolveDotsConfig, type DotsGameConfig } from "./dots/board.js";
import { dotsRules } from "./dots/rules.js";
import type { GoGameConfig } from "./go/config.js";
import { goRules } from "./go/rules.js";
import { gomokuDefaults, gomokuRules, type GomokuGameConfig } from "./gomoku/rules.js";
import { hexDefaults, hexRules, type HexGameConfig } from "./hex/rules.js";
import { othelloRules, standardOthelloDimensions, type OthelloGameConfig } from "./othello/rules.js";
import { quantumRules, type QuantumGoGameConfig } from "./quantum-go/rules.js";

export type GameConfig =
  | AmazonsGameConfig
  | CheckersGameConfig
  | ChessGameConfig
  | DotsGameConfig
  | GoGameConfig
  | GomokuGameConfig
  | HexGameConfig
  | OthelloGameConfig
  | QuantumGoGameConfig;

function freezeConfig(value: unknown): void {
  if (!value || typeof value !== "object" || Object.isFrozen(value)) return;
  Object.freeze(value);
  for (const child of Object.values(value)) freezeConfig(child);
}

function definition<Position, Choice extends MoveChoice>(config: GameConfig, rules: Rules<Position, Choice>) {
  const owned = structuredClone(config);
  freezeConfig(owned);
  return { config: owned, game: new GameTree(rules) };
}

// Store the validated embedding and topology. The engine rebuilds adjacency on replay.
function recordBoard({ vertices, edges }: BoardGraph) {
  return { vertices, edges };
}

/** Resolves a game request before it can be used for play, preview, or replay. */
export function prepareGame(input: unknown) {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("Invalid game configuration.");
  const config = input as GameConfig;
  switch (config.game) {
    case "chess": {
      const rules = chessRules(config);
      return definition(rules.resolved, rules);
    }
    case "go": {
      const rules = goRules(config.rules);
      return definition({ game: "go", rules: { ...rules.resolved, board: recordBoard(rules.board) } }, rules);
    }
    case "amazons": {
      const rules = amazonsRules(config);
      return definition(rules.resolved, rules);
    }
    case "checkers": {
      const rules = checkersRules(undefined, 1, config.variant, config.dimensions);
      return definition(rules.resolved, rules);
    }
    case "othello": {
      const dimensions = config.dimensions === undefined ? standardOthelloDimensions : config.dimensions;
      const rules = othelloRules(dimensions);
      return definition({ game: "othello", dimensions: { width: dimensions.width, height: dimensions.height } }, rules);
    }
    case "gomoku": {
      const { variant = gomokuDefaults.variant, size = gomokuDefaults.size, winLength = gomokuDefaults.winLength } = config;
      return definition({ game: "gomoku", variant, size, winLength }, gomokuRules(variant, size, winLength));
    }
    case "hex": {
      const { size = hexDefaults.size, swap = hexDefaults.swap } = config;
      return definition({ game: "hex", size, swap }, hexRules(size, swap));
    }
    case "dots": {
      const resolved = resolveDotsConfig(config);
      const rules = dotsRules(resolved);
      return definition({ game: "dots", board: recordBoard(rules.board), faces: resolved.faces }, rules);
    }
    case "quantum-go": {
      const rules = quantumRules(config);
      return definition({ ...rules.resolved, board: recordBoard(rules.board) }, rules);
    }
    default:
      throw new Error("Unknown game.");
  }
}

export type OpenGame = ReturnType<typeof prepareGame>["game"];

export { recordKey as gameConfigKey } from "../core/record-key.js";
