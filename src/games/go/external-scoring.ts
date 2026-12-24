/** Named conventions belong to the SGF, GTP and Goes adapters. The game
 * itself only sees scoring coefficients. */
import { areaScoring, territoryScoring, type ColorScoring } from "./config.js";

const names = ["area", "territory", "stone", "territoryonly"] as const;
export type ExternalScoring = typeof names[number];

export function isExternalScoring(value: unknown): value is ExternalScoring {
  return names.some(name => value === name);
}

/** Points for surviving stones and empty regions. Each format supplies its
 * own prisoner convention when captures also count. */
export function boardWeights(name: ExternalScoring, seats: number, players: readonly number[]): ColorScoring {
  const area = areaScoring(seats, players);
  if (name === "area") return area;
  const zero = area.stones.map(() => 0);
  return name === "stone" ? { ...area, territory: zero } : { ...area, stones: zero };
}

export function scoringWeights(name: ExternalScoring): readonly ColorScoring[] {
  if (name === "territory") return territoryScoring;
  return [0, 1].map(seat => boardWeights(name, 2, [seat]));
}

const profiles = names.map(name => ({ name, weights: scoringWeights(name) }));

/** Only advertise a two-color profile when every coefficient agrees. */
export function externalScoring(scoring: readonly ColorScoring[]): ExternalScoring | undefined {
  const equal = (a: readonly number[], b: readonly number[]) => a.length === b.length && a.every((x, i) => x === b[i]);
  return profiles.find(({ weights }) => weights.length === scoring.length && weights.every((w, i) => {
    const s = scoring[i];
    return equal(w.territory, s.territory) && equal(w.stones, s.stones)
      && w.captures.length === s.captures.length && w.captures.every((row, j) => equal(row, s.captures[j]));
  }))?.name;
}
