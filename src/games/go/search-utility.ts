import { defaultGoSearchUtility, type GoSearchUtility, type SearchControl } from "../../core/views.generated.js";

export function readSearchUtility(input: unknown, control?: SearchControl | null): GoSearchUtility | undefined {
  if (input === undefined) return;
  if (control !== undefined && control !== "scoreCenter") throw new Error("This game does not support score centering.");
  if (!input || typeof input !== "object" || Array.isArray(input)
    || Object.keys(input).some(key => !Object.hasOwn(defaultGoSearchUtility, key))) {
    throw new Error("Invalid search utility settings.");
  }
  const settings = { ...defaultGoSearchUtility, ...input };
  const { dynamicScoreFraction, dynamicCenterZeroWeight, dynamicCenterScale } = settings;
  if (![dynamicScoreFraction, dynamicCenterZeroWeight].every(x => Number.isFinite(x) && x >= 0 && x <= 1)) {
    throw new Error("Dynamic score fraction and center zero weight must be between 0 and 1.");
  }
  if (!Number.isFinite(dynamicCenterScale) || dynamicCenterScale <= 0) {
    throw new Error("Dynamic center scale must be positive.");
  }
  return dynamicScoreFraction === 0 ? undefined : settings;
}
