import { playPuct, type Puct } from "../core/views.generated.js";

export const puctLabels: Record<keyof Puct, string> = {
  coefficient: "Exploration coefficient",
  logGrowthCoeff: "Log growth coefficient",
  logGrowthBase: "Log growth base",
  fpuReduction: "FPU reduction",
  rootFpuReduction: "Root FPU reduction",
  fpuParentWeightPow: "FPU parent weight exponent",
};

export const puctKeys = Object.keys(playPuct) as (keyof Puct)[];

/** Canonicalize the default selection so identical searches can share results. */
export function readPuct(input: unknown): Puct | undefined {
  if (input === undefined) return;
  if (!input || typeof input !== "object" || Array.isArray(input)
    || Object.keys(input).some(key => !Object.hasOwn(playPuct, key))) {
    throw new Error("Invalid PUCT settings.");
  }
  const values = { ...playPuct, ...input };
  for (const key of puctKeys) {
    const n = values[key];
    if (!Number.isFinite(n) || n < 0 || (key === "logGrowthBase" && n === 0)) {
      throw new Error(puctLabels[key] + " must be finite and " + (key === "logGrowthBase" ? "positive." : "nonnegative."));
    }
  }
  return puctKeys.some(key => values[key] !== playPuct[key]) ? values : undefined;
}
