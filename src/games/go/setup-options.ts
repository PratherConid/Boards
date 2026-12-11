import { defaultStoneOwners, type GoOptions } from "./config.js";

export function addGoSeat(options: GoOptions): GoOptions {
  return {
    ...options,
    seats: [...options.seats, `Seat ${options.seats.length + 1}`],
    komi: [...(options.komi ?? options.seats.map(() => 0)), 0],
    stoneOwners: defaultStoneOwners(options),
    playerLimits: options.playerLimits?.map(row => [...row, null]),
  };
}

function without<T>(items: readonly T[], index: number): T[] {
  return items.filter((_, current) => current !== index);
}

function withoutId(ids: readonly number[], removed: number): number[] {
  return ids.filter(id => id !== removed).map(id => id > removed ? id - 1 : id);
}

export function removeGoSeat(options: GoOptions, index: number): GoOptions {
  if (!Number.isSafeInteger(index) || index < 0 || index >= options.seats.length) throw new Error("Unknown Go seat.");
  if (options.seats.length <= 2) throw new Error("Go needs at least two seats.");
  const turns = options.turns.filter(turn => turn.player !== index)
    .map(turn => ({ ...turn, player: turn.player > index ? turn.player - 1 : turn.player }));
  if (!turns.length) throw new Error("Assign at least one turn to a remaining seat first.");
  return {
    ...options, turns, seats: without(options.seats, index), komi: options.komi && without(options.komi, index),
    playerLimits: options.playerLimits?.map(row => without(row, index)),
    stoneOwners: defaultStoneOwners(options).map(owners => withoutId(owners, index)),
  };
}

export function addGoStone(options: GoOptions, color: string): GoOptions {
  return {
    ...options, stones: [...options.stones, { name: `Stone ${options.stones.length + 1}`, color }],
    stoneOwners: [...defaultStoneOwners(options), []],
    globalLimits: options.globalLimits && [...options.globalLimits, null],
    playerLimits: options.playerLimits && [...options.playerLimits, options.seats.map(() => null)],
  };
}

export function removeGoStone(options: GoOptions, index: number): GoOptions {
  if (!Number.isSafeInteger(index) || index < 0 || index >= options.stones.length) throw new Error("Unknown Go stone color.");
  if (options.stones.length <= 1) throw new Error("Go needs at least one stone color.");
  const id = index + 1;
  return {
    ...options, stones: without(options.stones, index), stoneOwners: without(defaultStoneOwners(options), index),
    globalLimits: options.globalLimits && without(options.globalLimits, index),
    playerLimits: options.playerLimits && without(options.playerLimits, index),
    turns: options.turns.map(turn => ({
      ...turn, stones: withoutId(turn.stones, id),
      protected: turn.protected && withoutId(turn.protected, id), friendly: turn.friendly && withoutId(turn.friendly, id),
    })),
    setup: options.setup?.map(stone => stone === id ? 0 : stone > id ? stone - 1 : stone),
  };
}
