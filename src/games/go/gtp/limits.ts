import type { KoRule, ScoreRule } from "../config.js";

interface Range {
  readonly min: number;
  readonly max: number;
}

/** Limits belong to an installation. A fixed-rules engine can participate
 * when its configured rules match the game, without a rules command. */
export interface GtpLimits {
  readonly rules: {
    readonly ko: readonly KoRule[];
    readonly scoring: ScoreRule;
    readonly suicide: boolean;
  };
  readonly boardSizes?: Range | readonly number[];
  readonly komi?: Range & { readonly step?: number };
}

function object(value: unknown, fields: string[], name: string) {
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).some(key => !fields.includes(key))) {
    throw new Error(`Invalid GTP ${name}.`);
  }
  return value as Record<string, unknown>;
}

function readRules(value: unknown, setRules: boolean): GtpLimits["rules"] {
  const { ko, scoring, suicide } = object(value, ["ko", "scoring", "suicide"], "rules");
  if (!Array.isArray(ko) || !ko.length || ko.some(rule => !["simple", "positional", "situational"].includes(rule))
    || (scoring !== "area" && scoring !== "stone" && scoring !== "territory" && scoring !== "territoryonly")
    || typeof suicide !== "boolean") throw new Error("Declare the engine's ko, scoring and suicide rules.");
  if (!setRules && ko.length !== 1) throw new Error("Multiple ko rules require kata-set-rules.");
  // The supported kata-set-rules translation has no territory encore or
  // single-stone self-capture. Other fixed configurations need no translation.
  if (setRules && (scoring !== "area" || suicide)) {
    throw new Error("Boards supports kata-set-rules with area scoring and suicide disabled.");
  }
  return { ko, scoring, suicide };
}

function readSizes(value: unknown): GtpLimits["boardSizes"] {
  if (value === undefined) return;
  const side = (size: unknown): size is number => typeof size === "number" && Number.isSafeInteger(size) && size >= 2;
  if (Array.isArray(value)) {
    if (!value.length || !value.every(side)) throw new Error("Invalid GTP board sizes.");
    return value;
  }
  const { min, max } = object(value, ["min", "max"], "board sizes");
  if (!side(min) || !side(max) || min > max) throw new Error("Invalid GTP board size range.");
  return { min, max };
}

function readKomi(value: unknown): GtpLimits["komi"] {
  if (value === undefined) return;
  const { min, max, step } = object(value, ["min", "max", "step"], "komi");
  const finite = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n);
  if (!finite(min) || !finite(max) || min > max || (step !== undefined && (!finite(step) || step <= 0))) {
    throw new Error("Invalid GTP komi range or step.");
  }
  return { min, max, step };
}

export function readLimits(data: Record<string, unknown>, setRules: boolean): GtpLimits {
  return { rules: readRules(data.rules, setRules), boardSizes: readSizes(data.board_sizes), komi: readKomi(data.komi) };
}
