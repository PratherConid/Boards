import { compileClegBoard } from "../../core/cleg/index.js";
import { goRules } from "./rules.js";
import type { GoConfig, KoRule, ScoreRule } from "./config.js";

const palette = [
  ["Black", "#282929"], ["White", "#f9f5e8"], ["Red", "#b65852"], ["Jade", "#438670"],
  ["Gold", "#dab052"], ["Blue", "#53799f"], ["Violet", "#806287"], ["Cyan", "#428f97"],
  ["Rose", "#bf7792"], ["Brown", "#856350"],
] as const;

function flags(marked: number[] | undefined, count: number): number[] {
  if (marked === undefined) return [];
  if (!Array.isArray(marked) || marked.length !== count || marked.some(flag => flag !== 0 && flag !== 1)) {
    throw new Error("Invalid Goes stone flags.");
  }
  return marked.flatMap((enabled, index) => enabled ? [index + 1] : []);
}

export interface GoesPreset {
  readonly boardDescr: string;
  readonly numPlayers: number;
  readonly numStones: number;
  readonly turnList: readonly { player: number; stones: number[]; protected?: number[]; friendly?: number[] }[];
  readonly playerStonePlaceLimit?: readonly (readonly (number | null)[])[];
  readonly globalStonePlaceLimit?: readonly (number | null)[];
  readonly stoneToPlayerMap?: Readonly<Record<string, number[]>>;
  readonly forcedPassOnly?: boolean;
  readonly scoreRule?: ScoreRule;
  readonly komi?: readonly number[];
  readonly koRule?: KoRule;
  readonly allowSuicide?: boolean;
  readonly maxPlies?: number | null;
}

export function importGoesPreset(preset: GoesPreset, seed: number | null = 0): GoConfig {
  const { numPlayers, numStones } = preset;
  if (!Number.isSafeInteger(numPlayers) || numPlayers < 2 || numPlayers > 128
      || !Number.isSafeInteger(numStones) || numStones < 1 || numStones > 128) {
    throw new Error("Invalid Goes seat or stone count.");
  }
  if (typeof preset.boardDescr !== "string" || !Array.isArray(preset.turnList)) throw new Error("Invalid Goes game preset.");
  const stones = Array.from({ length: numStones }, (_, index) => {
    const colors = palette[index % palette.length];
    return { name: index < palette.length ? colors[0] : `Stone ${index + 1}`, color: colors[1] };
  });
  const config: GoConfig = {
    board: compileClegBoard(preset.boardDescr, seed),
    seats: Array.from({ length: numPlayers }, (_, index) => numPlayers === 2 && numStones === 2 ? stones[index].name : `Player ${index + 1}`),
    stones,
    turns: preset.turnList.map(turn => ({
      player: turn.player - 1, stones: flags(turn.stones, numStones),
      protected: flags(turn.protected, numStones), friendly: flags(turn.friendly, numStones),
    })),
    stoneOwners: preset.stoneToPlayerMap && stones.map((_, index) =>
      (preset.stoneToPlayerMap?.[String(index + 1)] ?? []).map(seat => seat - 1)),
    playerLimits: preset.playerStonePlaceLimit, globalLimits: preset.globalStonePlaceLimit,
    forcedPassOnly: preset.forcedPassOnly, scoreRule: preset.scoreRule, komi: preset.komi,
    koRule: preset.koRule, allowSuicide: preset.allowSuicide, maxPlies: preset.maxPlies,
  };
  goRules(config);
  return config;
}
