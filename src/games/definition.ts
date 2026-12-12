import { GameTree } from "../core/game-tree.js";
import type { MoveChoice } from "../core/move.js";
import type { Rules } from "../core/rules.js";
import { amazonsRules } from "./amazons/rules.js";
import { checkersRules, resolveCheckersConfig, type CheckersGameConfig } from "./checkers/rules.js";
import { chessRules, resolveChessConfig, type ChessGameConfig } from "./chess/rules.js";
import { resolveDotsConfig, type DotsGameConfig } from "./dots/board.js";
import { dotsRules } from "./dots/rules.js";
import { prepareGo, resolvedGoConfig, type GoGameConfig } from "./go/config.js";
import { goRulesFromSettings } from "./go/rules.js";
import { gomokuDefaults, gomokuRules, type GomokuGameConfig } from "./gomoku/rules.js";
import { hexDefaults, hexRules, type HexGameConfig } from "./hex/rules.js";
import { othelloRules, standardOthelloDimensions, type OthelloGameConfig } from "./othello/rules.js";
import { quantumDefaults, quantumRules, type QuantumGoGameConfig } from "./quantum-go/rules.js";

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

/** Resolves a game request before it can be used for play, preview, or replay. */
export function prepareGame(input: unknown) {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("Invalid game configuration.");
  const config = input as GameConfig;
  switch (config.game) {
    case "chess": {
      const resolved = resolveChessConfig(config);
      return definition(resolved, chessRules(resolved.fen, resolved.dimensions, resolved));
    }
    case "go": {
      const settings = prepareGo(config.rules);
      return definition({ game: "go", rules: resolvedGoConfig(settings) }, goRulesFromSettings(settings));
    }
    case "amazons":
      return definition({ game: "amazons" }, amazonsRules());
    case "checkers": {
      const resolved = resolveCheckersConfig(config);
      return definition(resolved, checkersRules(undefined, 1, resolved.variant, resolved.dimensions));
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
      const { vertices, edges } = rules.board;
      return definition({ game: "dots", board: { vertices, edges }, faces: resolved.faces }, rules);
    }
    case "quantum-go": {
      const { size = quantumDefaults.size, maxWorlds = quantumDefaults.maxWorlds } = config;
      return definition({ game: "quantum-go", size, maxWorlds }, quantumRules(size, maxWorlds));
    }
    default:
      throw new Error("Unknown game.");
  }
}

export type OpenGame = ReturnType<typeof prepareGame>["game"];

/** Object property order is irrelevant, while vertex, turn, and face order are significant. */
export function gameConfigKey(config: GameConfig): string {
  return JSON.stringify(config, (_, value: unknown) => {
    if (!value || typeof value !== "object" || Array.isArray(value)) return value;
    const entries = Object.entries(value);
    entries.sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
    return Object.fromEntries(entries);
  });
}
