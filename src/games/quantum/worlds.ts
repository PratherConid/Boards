import type { ChanceOutcome } from "../../core/chance.js";
import type { GoPosition, GoSettings } from "../go/config.js";
import { goPlacements } from "../go/movement.js";
import { advanceGo } from "../go/position.js";

export interface Alternative {
  readonly world: GoPosition;
  readonly captures: readonly number[];
}

export type Measurement =
  | { readonly kind: "capture"; readonly alternatives: readonly Alternative[] }
  | { readonly kind: "collapse"; readonly reason: "pass" | "limit" | "end" };

export interface ObservedCapture {
  readonly sites: readonly number[];
  readonly captureChance: number;
  readonly outcomeChance: number;
}

export function possibilities(
  worlds: readonly GoPosition[], settings: GoSettings, sites: readonly number[],
): Alternative[] | undefined {
  const targets = new Set(sites);
  const possibleSites = new Set<number>();
  const alternatives = worlds.flatMap(world =>
    goPlacements(world, settings, targets).placements.map(placement => {
      possibleSites.add(placement.vertex);
      return { world: advanceGo(world, settings, placement, placement.captures, 0), captures: placement.captures };
    }));
  return possibleSites.size === targets.size ? alternatives : undefined;
}

function captureId(removed: readonly number[]): string {
  return "captures:" + removed.join(",");
}

export function outcomes(worlds: readonly GoPosition[], measurement: Measurement | null): ChanceOutcome[] {
  if (!measurement) return [];
  if (measurement.kind === "collapse") {
    const label = measurement.reason === "end" ? "Board determined for scoring"
      : measurement.reason === "pass" ? "Board determined after passes" : "Board determined at reality limit";
    return worlds.map((_, index) => ({ id: `world:${index}`, weight: 1, label }));
  }
  const groups = new Map<string, ChanceOutcome>();
  for (const { captures } of measurement.alternatives) {
    const id = captureId(captures);
    const previous = groups.get(id);
    const label = captures.length ? `Measurement · ${captures.length} captured` : "Measurement · no capture";
    groups.set(id, { id, label, weight: (previous?.weight ?? 0) + 1 });
  }
  return [...groups.values()];
}

export function measurementResult(worlds: readonly GoPosition[], measurement: Measurement, outcome: string): {
  worlds: readonly GoPosition[];
  observed?: ObservedCapture;
} {
  if (measurement.kind === "capture") {
    const consistent = measurement.alternatives.filter(alternative => captureId(alternative.captures) === outcome);
    if (consistent.length) {
      const total = measurement.alternatives.length;
      return {
        worlds: consistent.map(alternative => alternative.world),
        observed: {
          sites: consistent[0].captures,
          captureChance: measurement.alternatives.filter(alternative => alternative.captures.length > 0).length / total,
          outcomeChance: consistent.length / total,
        },
      };
    }
  } else {
    const index = /^world:(\d+)$/.exec(outcome)?.[1];
    if (index !== undefined && worlds[Number(index)]) return { worlds: [worlds[Number(index)]] };
  }
  throw new Error("Invalid measurement outcome.");
}
