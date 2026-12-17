import { compileClegBoard } from "../../core/cleg/index.js";
import { goRules } from "./rules.js";
import { goStonePalette, type GoConfig, type KoRule, type ScoreRule } from "./config.js";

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
  if (!Number.isSafeInteger(numPlayers) || numPlayers < 1 || numPlayers > 128
      || !Number.isSafeInteger(numStones) || numStones < 1 || numStones > 128) {
    throw new Error("Invalid Goes seat or stone count.");
  }
  if (typeof preset.boardDescr !== "string" || !Array.isArray(preset.turnList)) throw new Error("Invalid Goes game preset.");
  const stones = Array.from({ length: numStones }, (_, index) => goStonePalette[index % goStonePalette.length]);
  const config: GoConfig = {
    board: compileClegBoard(preset.boardDescr, seed),
    cleg: { source: preset.boardDescr, seed },
    seatCount: numPlayers,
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
