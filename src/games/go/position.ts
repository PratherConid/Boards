import type { GoPosition, GoSettings } from "./config.js";
import type { Placement } from "./movement.js";
import { recordGoPosition } from "./repetition.js";

export function initialGo(settings: GoSettings): GoPosition {
  const { setup, stones, seats } = settings;
  return {
    stones: setup, history: recordGoPosition(setup, 0, null), ply: 0, passes: 0, resigned: [],
    playerPlacements: stones.map(() => seats.map(() => 0)), totals: stones.map(() => 0), captures: seats.map(() => 0),
  };
}

export function advanceGo(
  position: GoPosition, settings: GoSettings, placement: Placement | undefined, removed: readonly number[], passes: number,
): GoPosition {
  const stones = [...position.stones];
  const ply = position.ply + 1;
  const actor = settings.turns[position.ply % settings.turns.length].player;
  const captures = [...position.captures];
  const playerPlacements = position.playerPlacements.map(row => [...row]);
  const totals = [...position.totals];
  if (placement) {
    const { stone, vertex } = placement;
    stones[vertex] = stone;
    playerPlacements[stone - 1][actor]++;
    totals[stone - 1]++;
  }
  for (const vertex of removed) stones[vertex] = 0;
  captures[actor] += removed.length;
  return {
    stones, ply, history: recordGoPosition(stones, ply % settings.turns.length, position.history),
    playerPlacements, totals, passes, captures, resigned: position.resigned,
  };
}
