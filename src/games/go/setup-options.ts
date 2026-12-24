import { areaScoring, defaultScoring, type GoOptions } from "./config.js";

// Check the engine's allocation limit before building per-seat inputs or arrays.
export function checkGoSeatCount(count: number, colors: number): void {
  if (!Number.isSafeInteger(count) || count < 1) throw new Error("Go seat count must be a positive integer.");
  if (count * count * Math.max(1, colors) > 1_000_000) throw new Error("Too many seat and stone combinations.");
}

export function resizeGoSeats(options: GoOptions, seatCount: number): GoOptions {
  checkGoSeatCount(seatCount, options.stones.length);
  if (seatCount === options.seatCount) return options;
  // Keep custom schedules intact where possible. A cyclic schedule stays cyclic
  // as the seat count changes, without changing the colors offered on any turn.
  const cyclic = options.turns.every((turn, slot) => turn.player === slot % options.seatCount);
  const turns = options.turns.map((turn, slot) => cyclic || turn.player >= seatCount
    ? { ...turn, player: slot % seatCount } : turn);
  const resize = (row: readonly number[]) => Array.from({ length: seatCount }, (_, i) => row[i] ?? 0);
  return {
    ...options, seatCount, turns,
    komi: Array.from({ length: seatCount }, (_, i) => options.komi?.[i] ?? 0),
    scoring: options.scoring?.map(({ territory, stones, captures }) => ({
      territory: resize(territory), stones: resize(stones),
      captures: Array.from({ length: seatCount }, (_, i) => resize(captures[i] ?? [])),
    })),
    playerLimits: options.playerLimits?.map(row => Array.from({ length: seatCount }, (_, i) => row[i] ?? null)),
  };
}

function without<T>(items: readonly T[], index: number): T[] {
  return items.filter((_, current) => current !== index);
}

function withoutId(ids: readonly number[], removed: number): number[] {
  return ids.filter(id => id !== removed).map(id => id > removed ? id - 1 : id);
}

export function addGoStone(options: GoOptions, color: string): GoOptions {
  checkGoSeatCount(options.seatCount, options.stones.length + 1);
  return {
    ...options, stones: [...options.stones, color],
    scoring: [...defaultScoring(options), areaScoring(options.seatCount, [])],
    globalLimits: options.globalLimits && [...options.globalLimits, null],
    playerLimits: options.playerLimits && [...options.playerLimits, Array<number | null>(options.seatCount).fill(null)],
  };
}

export function removeGoStone(options: GoOptions, index: number): GoOptions {
  if (!Number.isSafeInteger(index) || index < 0 || index >= options.stones.length) throw new Error("Unknown Go stone color.");
  if (options.stones.length <= 1) throw new Error("Go needs at least one stone color.");
  const id = index + 1;
  return {
    ...options, stones: without(options.stones, index), scoring: without(defaultScoring(options), index),
    globalLimits: options.globalLimits && without(options.globalLimits, index),
    playerLimits: options.playerLimits && without(options.playerLimits, index),
    turns: options.turns.map(turn => ({
      ...turn, stones: withoutId(turn.stones, id),
      protected: turn.protected && withoutId(turn.protected, id), friendly: turn.friendly && withoutId(turn.friendly, id),
    })),
    setup: options.setup?.map(stone => stone === id ? 0 : stone > id ? stone - 1 : stone),
  };
}
