import { evaluationFields, manifestFields } from "../../../ai/manifest.js";

export interface Spin {
  readonly min: number;
  readonly max: number;
  readonly default: number;
}

const fields = ["score", "depth", "nodes", "pv"] as const;
export type UciField = typeof fields[number];

export const uciOptions = { chess960: "UCI_Chess960", skillLevel: "Skill Level", multiPv: "MultiPV" } as const;

export interface UciCapabilities {
  readonly chess960: boolean;
  readonly fenLimits: {
    readonly maxHalfmoveClock?: number;
    readonly maxFullmoveNumber?: number;
    readonly standardMaterial: boolean;
  };
  readonly skillLevel?: Spin;
  readonly multiPv?: Spin;
  readonly evaluation: readonly UciField[];
  readonly analysis: boolean;
  readonly continuous: boolean;
}

function fenLimits(input: unknown = {}): UciCapabilities["fenLimits"] {
  const limits = manifestFields(input, ["max_halfmove_clock", "max_fullmove_number", "standard_material"], "UCI FEN limits");
  function maximum(key: string, min: number) {
    const value = limits[key];
    if (value === undefined) return;
    if (typeof value !== "number" || !Number.isSafeInteger(value) || value < min) throw new Error(`Invalid UCI ${key}.`);
    return value;
  }
  const { standard_material: standardMaterial = false } = limits;
  if (typeof standardMaterial !== "boolean") throw new Error("standard_material must be a boolean.");
  return {
    maxHalfmoveClock: maximum("max_halfmove_clock", 0), maxFullmoveNumber: maximum("max_fullmove_number", 1), standardMaterial,
  };
}

function spin(value: unknown, name: string): Spin | undefined {
  if (value === undefined) return;
  const { min, max, default: initial } = manifestFields(value, ["min", "max", "default"], "UCI " + name);
  const integer = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n);
  if (!integer(min) || !integer(max) || !integer(initial) || min > initial || initial > max) {
    throw new Error(`Invalid UCI range or default for ${name}.`);
  }
  return { min, max, default: initial };
}

/** The administrator can expose a subset of the engine's options and ranges.
 * The UCI handshake checks this contract on first use of each process. */
export function resolveUciCapabilities(input: unknown = {}): UciCapabilities {
  const data = manifestFields(input, ["uci_options", "evaluation", "fen_limits"], "UCI capabilities");
  const { uci_options = {} } = data;
  const options = manifestFields(uci_options, Object.values(uciOptions), "UCI options");
  const { [uciOptions.chess960]: chess960 = false } = options;
  if (typeof chess960 !== "boolean") throw new Error("UCI_Chess960 must be a boolean.");
  const skillLevel = spin(options[uciOptions.skillLevel], uciOptions.skillLevel);
  const multiPv = spin(options[uciOptions.multiPv], uciOptions.multiPv);
  const evaluation = evaluationFields("UCI", fields, data.evaluation);
  if (multiPv && (multiPv.min < 1 || !evaluation.includes("pv"))) {
    throw new Error("MultiPV requires a positive range and pv evaluation.");
  }
  const analysis = evaluation.length > 0;
  return { chess960, fenLimits: fenLimits(data.fen_limits), skillLevel, multiPv, evaluation, analysis, continuous: analysis };
}
