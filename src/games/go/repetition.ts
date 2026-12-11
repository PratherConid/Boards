import type { KoRule } from "./config.js";

export interface GoHistory {
  readonly stones: readonly number[];
  readonly slot: number;
  readonly fingerprint: number;
  readonly previous: GoHistory | null;
}

function stoneFingerprint(vertex: number, stone: number): number {
  if (stone === 0) return 0;
  let value = Math.imul(vertex + 1, 0x9e3779b1) ^ Math.imul(stone, 0x85ebca6b);
  value = Math.imul(value ^ (value >>> 16), 0x7feb352d);
  value = Math.imul(value ^ (value >>> 15), 0x846ca68b);
  return value ^ (value >>> 16);
}

export function recordGoPosition(stones: readonly number[], slot: number, previous: GoHistory | null): GoHistory {
  const fingerprint = stones.reduce((hash, stone, vertex) => hash ^ stoneFingerprint(vertex, stone), 0);
  return { stones, slot, fingerprint, previous };
}

export function goRepetition(history: GoHistory, rule: KoRule, nextSlot: number) {
  const candidates = new Map<number, GoHistory[]>();
  const simple = rule === "simple";
  for (let earlier = simple ? history.previous : history; earlier; earlier = simple ? null : earlier.previous) {
    if (rule === "situational" && earlier.slot !== nextSlot) continue;
    const group = candidates.get(earlier.fingerprint);
    if (group) group.push(earlier);
    else candidates.set(earlier.fingerprint, [earlier]);
  }
  const stones = history.stones;
  return (vertex: number, stone: number, captures: ReadonlySet<number>): boolean => {
    let hash = history.fingerprint ^ stoneFingerprint(vertex, stone);
    for (const at of captures) hash ^= stoneFingerprint(at, at === vertex ? stone : stones[at]);
    // The fingerprint selects candidates. Only an exact board match prohibits a move.
    return candidates.get(hash)?.some(prior => prior.stones.every((value, at) =>
      value === (captures.has(at) ? 0 : at === vertex ? stone : stones[at]))) ?? false;
  };
}
