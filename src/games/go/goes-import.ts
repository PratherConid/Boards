import { rectangularBoard, triangularBoard, type GraphDefinition } from "../../core/board.js";
import { diagonalGrid, latticeBoard, twistedSquareBoard } from "../../core/topologies.js";
import { prepareGo, type GoConfig, type KoRule, type ScoreRule } from "./config.js";

const palette = [
  ["Black", "#282929"], ["White", "#f9f5e8"], ["Red", "#b65852"], ["Jade", "#438670"],
  ["Gold", "#dab052"], ["Blue", "#53799f"], ["Violet", "#806287"], ["Cyan", "#428f97"],
  ["Rose", "#bf7792"], ["Brown", "#856350"],
] as const;

export function goesBoard(program: string): GraphDefinition {
  const source = program.trim().replace(/;$/, "").trim();
  const simple = /^(rectB|rectdB|triB|twsqB|gtsqB|cublatB)\(\s*(\d+(?:\s*,\s*\d+)*)\s*\)$/.exec(source);
  if (simple) {
    const args = simple[2].split(",").map(Number);
    if (args.some(size => !Number.isSafeInteger(size) || size < 1 || size > 1024)) throw new Error("Invalid board dimensions.");
    if (simple[1] === "triB" && args.length === 1 && args[0] <= 180) return triangularBoard(args[0]);
    if (simple[1] === "cublatB" && args.length === 3) return latticeBoard(args);
    if (simple[1] === "twsqB" && args.length === 3) return twistedSquareBoard(args[0], args[1], args[2]);
    if (simple[1] === "gtsqB" && args.length === 3) return twistedSquareBoard(args[0], args[1], args[2], "corner");
    if (simple[1] === "rectdB" && args.length === 3) return diagonalGrid(args[0], args[1], args[2]);
    if (simple[1] === "rectB" && args.length === 2 && args[0] * args[1] <= 16384) return rectangularBoard(args[0], args[1]);
    throw new Error("Invalid arguments for the Goes board constructor.");
  }
  const cube = /^hcubB\(\s*(\d+)\s*,\s*\[\s*(\d+(?:\s*,\s*\d+)*)\s*\]\s*\)$/.exec(source);
  if (cube) return latticeBoard(cube[2].split(",").map(Number), Number(cube[1]));
  throw new Error("Try rectB, rectdB, triB, twsqB, gtsqB, cublatB, or hcubB. The command-line importer supports other Cleg programs.");
}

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

export function importGoesPreset(preset: GoesPreset, board?: GraphDefinition): GoConfig {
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
    board: board ?? goesBoard(preset.boardDescr),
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
  prepareGo(config);
  return config;
}
