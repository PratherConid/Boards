import { playPuct, type Puct, type PuctMode } from "../core/views.generated.js";

export const puctModes: Record<PuctMode, string> = {
  sequential: "Sequential",
  flat: "Flat",
};

type NumericKey = Exclude<keyof Puct, "mode">;
export const puctLabels: Record<NumericKey, string> = {
  coefficient: "Exploration coefficient",
  logGrowthCoeff: "Log growth coefficient",
  logGrowthBase: "Log growth base",
  fpuReduction: "FPU reduction",
  rootFpuReduction: "Root FPU reduction",
  fpuParentWeightPow: "FPU parent weight exponent",
};

export const puctKeys = Object.keys(puctLabels) as NumericKey[];

/** Canonicalize the default selection so identical searches can share results. */
export function readPuct(input: unknown): Puct | undefined {
  if (input === undefined) return;
  if (!input || typeof input !== "object" || Array.isArray(input)
    || Object.keys(input).some(key => !Object.hasOwn(playPuct, key))) {
    throw new Error("Invalid PUCT settings.");
  }
  const values = { ...playPuct, ...input };
  if (typeof values.mode !== "string" || !Object.hasOwn(puctModes, values.mode)) {
    throw new Error("Invalid PUCT mode.");
  }
  for (const key of puctKeys) {
    const n = values[key];
    if (!Number.isFinite(n) || n < 0 || (key === "logGrowthBase" && n === 0)) {
      throw new Error(puctLabels[key] + " must be finite and " + (key === "logGrowthBase" ? "positive." : "nonnegative."));
    }
  }
  return values.mode !== playPuct.mode || puctKeys.some(key => values[key] !== playPuct[key]) ? values : undefined;
}
