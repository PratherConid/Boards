import { compileClegBoard } from "../../core/cleg/index.js";
import { goStonePalette, type GoConfig, type KoRule } from "./config.js";
import { boardWeights, isExternalScoring, type ExternalScoring } from "./external-scoring.js";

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
  readonly scoreRule?: ExternalScoring;
  readonly komi?: readonly number[];
  readonly koRule?: KoRule;
  readonly allowSuicide?: boolean;
  readonly maxPlies?: number | null;
}

function goesScoring({ scoreRule = "area", numPlayers, numStones, stoneToPlayerMap }: GoesPreset) {
  if (!isExternalScoring(scoreRule)) throw new Error("Unknown Goes scoring convention.");
  return Array.from({ length: numStones }, (_, i) => {
    const players = stoneToPlayerMap ? (stoneToPlayerMap[String(i + 1)] ?? []).map(seat => seat - 1) : [i % numPlayers];
    if (players.some(id => !Number.isInteger(id) || id < 0 || id >= numPlayers)) {
      throw new Error("Unknown scoring seat in Goes preset.");
    }
    const weights = boardWeights(scoreRule, numPlayers, players);
    if (scoreRule !== "territory") return weights;
    // Preserve Goes records, which credit the mover even for self-captures.
    const captures = weights.captures.map((row, actor) => row.map((_, seat) => Number(seat === actor)));
    return { ...weights, captures };
  });
}

export function goesRules(preset: GoesPreset, seed: number | null): GoConfig {
  const { numPlayers, numStones } = preset;
  if (!Number.isSafeInteger(numPlayers) || numPlayers < 1 || numPlayers > 128
      || !Number.isSafeInteger(numStones) || numStones < 1 || numStones > 128) {
    throw new Error("Invalid Goes seat or stone count.");
  }
  if (typeof preset.boardDescr !== "string" || !Array.isArray(preset.turnList)) throw new Error("Invalid Goes game preset.");
  const stones = Array.from({ length: numStones }, (_, index) => goStonePalette[index % goStonePalette.length]);
  return {
    board: compileClegBoard(preset.boardDescr, seed),
    cleg: { source: preset.boardDescr, seed },
    seatCount: numPlayers,
    stones,
    turns: preset.turnList.map(turn => ({
      player: turn.player - 1, stones: flags(turn.stones, numStones),
      protected: flags(turn.protected, numStones), friendly: flags(turn.friendly, numStones),
    })),
    scoring: goesScoring(preset),
    playerLimits: preset.playerStonePlaceLimit, globalLimits: preset.globalStonePlaceLimit,
    forcedPassOnly: preset.forcedPassOnly, komi: preset.komi,
    koRule: preset.koRule, allowSuicide: preset.allowSuicide, maxPlies: preset.maxPlies,
  };
}
