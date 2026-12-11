import { graph, type GraphDefinition } from "../../core/board.js";
import { compileClegBoard } from "../../core/cleg/index.js";
import type { GoHistory } from "./repetition.js";

export type ScoreRule = "stone" | "territoryonly" | "area" | "territory";
export type KoRule = "simple" | "positional" | "situational";

export interface GoTurn {
  readonly player: number;
  readonly stones: readonly number[];
  readonly protected?: readonly number[];
  readonly friendly?: readonly number[];
}

export interface GoConfig {
  readonly board: GraphDefinition;
  readonly seats: readonly string[];
  readonly stones: readonly { readonly name: string; readonly color: string }[];
  readonly turns: readonly GoTurn[];
  readonly stoneOwners?: readonly (readonly number[])[];
  readonly playerLimits?: readonly (readonly (number | null)[])[];
  readonly globalLimits?: readonly (number | null)[];
  readonly forcedPassOnly?: boolean;
  readonly scoreRule?: ScoreRule;
  readonly komi?: readonly number[];
  readonly koRule?: KoRule;
  readonly allowSuicide?: boolean;
  readonly maxPlies?: number | null;
  readonly forbiddenGroupSize?: number;
  readonly setup?: readonly number[];
}

export type GoOptions = Omit<GoConfig, "board">;

export interface GoGameConfig {
  readonly game: "go";
  readonly rules: GoConfig;
}

export function defaultStoneOwners(options: GoOptions): readonly (readonly number[])[] {
  return options.stoneOwners ?? options.stones.map((_, color) => [color % options.seats.length]);
}

export interface GoPosition {
  readonly stones: readonly number[];
  readonly ply: number;
  readonly history: GoHistory;
  readonly playerPlacements: readonly (readonly number[])[];
  readonly totals: readonly number[];
  readonly captures: readonly number[];
  readonly passes: number;
  readonly resigned: readonly number[];
}

function list(values: readonly number[], low: number, high: number, label: string): number[] {
  if (!Array.isArray(values) || values.some(value => !Number.isInteger(value) || value < low || value >= high)) {
    throw new Error(`Invalid ${label}.`);
  }
  return [...new Set(values)];
}

function limit(value: number | null): number | null {
  if (value !== null && (!Number.isSafeInteger(value) || value < 0)) {
    throw new Error("Placement and ply limits must be nonnegative integers or null.");
  }
  return value;
}

export function prepareGo(config: GoConfig) {
  const board = graph(config.board);
  if (!Array.isArray(config.seats) || config.seats.length < 2
      || config.seats.some(label => typeof label !== "string" || !label.trim())) {
    throw new Error("Go needs at least two named seats.");
  }
  if (!Array.isArray(config.stones) || !config.stones.length
      || config.stones.some(stone => typeof stone?.name !== "string" || !stone.name.trim()
        || typeof stone.color !== "string" || !/^#[0-9a-f]{6}$/i.test(stone.color))) {
    throw new Error("Go stones need names and six-digit hex colors.");
  }
  const seats = [...config.seats];
  const stones = config.stones.map(stone => ({ ...stone }));
  const n = seats.length;
  const m = stones.length;
  if (!Array.isArray(config.turns) || !config.turns.length) throw new Error("Set up at least one turn.");
  const turns = config.turns.map(turn => ({
    player: list([turn.player], 0, n, "turn seat")[0],
    stones: list(turn.stones, 1, m + 1, "offered stones"),
    protected: new Set(list(turn.protected ?? [], 1, m + 1, "protected stones")),
    friendly: new Set(list(turn.friendly ?? [], 1, m + 1, "friendly stones")),
  }));
  const owners = defaultStoneOwners(config).map(row => list(row, 0, n, "stone owner"));
  const playerLimits = (config.playerLimits ?? stones.map(() => seats.map(() => null))).map(row => row.map(limit));
  const globalLimits = (config.globalLimits ?? stones.map(() => null)).map(limit);
  if (owners.length !== m || globalLimits.length !== m || playerLimits.length !== m || playerLimits.some(row => row.length !== n)) {
    throw new Error("Stone owners and placement limits must match the colors and seats.");
  }
  const komi = [...(config.komi ?? seats.map(() => 0))];
  if (komi.length !== n || komi.some(value => !Number.isFinite(value) || value < 0)) {
    throw new Error("Each seat needs a nonnegative komi.");
  }
  const scoreRule = config.scoreRule ?? "area";
  if (!["stone", "territoryonly", "area", "territory"].includes(scoreRule)) throw new Error("Unknown scoring rule.");
  const koRule = config.koRule ?? "situational";
  if (koRule !== "simple" && koRule !== "positional" && koRule !== "situational") throw new Error("Unknown Go ko rule.");
  const setup = [...(config.setup ?? board.vertices.map(() => 0))];
  if (setup.length !== board.vertices.length || setup.some(value => !Number.isInteger(value) || value < 0 || value > m)) {
    throw new Error("Initial stones must match the board and configured colors.");
  }
  const { allowSuicide = false, forcedPassOnly = false } = config;
  if (typeof allowSuicide !== "boolean" || typeof forcedPassOnly !== "boolean") throw new Error("Invalid Go rule flag.");
  const forbiddenGroupSize = config.forbiddenGroupSize;
  if (forbiddenGroupSize !== undefined && (!Number.isSafeInteger(forbiddenGroupSize) || forbiddenGroupSize < 2)) {
    throw new Error("A forbidden group size must be an integer of at least two.");
  }
  return {
    board, seats, stones, turns, owners, playerLimits, globalLimits, komi, scoreRule, koRule, setup,
    forcedPassOnly, allowSuicide, maxPlies: limit(config.maxPlies ?? null), forbiddenGroupSize,
  };
}

export type GoSettings = ReturnType<typeof prepareGo>;

export function resolvedGoConfig(settings: GoSettings): GoConfig {
  const {
    board: { vertices, edges }, seats, stones, turns, owners, playerLimits, globalLimits,
    komi, scoreRule, koRule, setup, forcedPassOnly, allowSuicide, maxPlies, forbiddenGroupSize,
  } = settings;
  return {
    board: { vertices, edges }, seats, stones, stoneOwners: owners,
    turns: turns.map(turn => ({ ...turn, protected: [...turn.protected], friendly: [...turn.friendly] })),
    playerLimits, globalLimits, komi, scoreRule, koRule, setup,
    forcedPassOnly, allowSuicide, maxPlies,
    ...(forbiddenGroupSize !== undefined && { forbiddenGroupSize }),
  };
}

export function standardGoOptions(): GoOptions {
  return {
    seats: ["Black", "White"],
    stones: [{ name: "Black", color: "#282929" }, { name: "White", color: "#f9f5e8" }],
    turns: [{ player: 0, stones: [1] }, { player: 1, stones: [2] }],
    komi: [0, 7.5],
  };
}

export function standardGo(size = 9, board: GraphDefinition = goRectangle(size, size)): GoConfig {
  return { ...standardGoOptions(), board };
}

export function goRectangle(width: number, height: number): GraphDefinition {
  if (![width, height].every(size => Number.isSafeInteger(size) && size > 0)) {
    throw new Error("Board width and height must be positive integers.");
  }
  return compileClegBoard(`rectB(${width}, ${height});`);
}
