import type { GoPosition, GoSettings } from "./config.js";
import { stoneGroups, type Group } from "./regions.js";
import { goRepetition } from "./repetition.js";

export interface Placement {
  readonly stone: number;
  readonly vertex: number;
  readonly captures: readonly number[];
}

function withinLimit(value: number, limit: number | null): boolean {
  return limit === null || value < limit;
}

export function goPlacements(position: GoPosition, settings: GoSettings, targets?: ReadonlySet<number>): {
  placements: Placement[];
  passCaptures: number[];
} {
  const stones = position.stones;
  const turn = settings.turns[position.ply % settings.turns.length];
  const neighbors = settings.board.neighbors;
  const { groups, at } = stoneGroups(stones, neighbors, turn.friendly);
  const unprotectedDead = groups.filter(group => group.liberties.size === 0 && !turn.protected.has(group.stone));
  const passCaptures = unprotectedDead.flatMap(group => group.members);
  const placements: Placement[] = [];
  const offeredStones = turn.stones.filter(stone =>
    withinLimit(position.playerPlacements[stone - 1][turn.player], settings.playerLimits[stone - 1][turn.player])
    && withinLimit(position.totals[stone - 1], settings.globalLimits[stone - 1]));
  if (position.resigned.includes(turn.player)) return { placements, passCaptures };
  const repeats = goRepetition(position.history, settings.koRule, (position.ply + 1) % settings.turns.length);

  for (const stone of offeredStones) {
    const earlyOpponents = new Set(passCaptures.filter(node => stones[node] !== stone));
    const earlyOwn = unprotectedDead.filter(group => group.stone === stone);
    for (const [vertex, placed] of stones.entries()) {
      if (placed !== 0 || (targets && !targets.has(vertex))) continue;
      const adjacent = new Set(neighbors[vertex].map(node => at[node]).filter((group): group is Group => Boolean(group)));
      const connectedOwn = [...adjacent].filter(group => group.stone === stone);
      const captured = new Set<number>();
      if (!turn.friendly.has(stone)) {
        for (const group of adjacent) {
          if (group.stone !== stone && !turn.protected.has(group.stone) && group.liberties.size === 1) {
            for (const node of group.members) captured.add(node);
          }
        }
      }
      const survives = neighbors[vertex].some(node => stones[node] === 0) || captured.size > 0
        || connectedOwn.some(group => group.liberties.size > 1 || [...group.opposing].some(node => earlyOpponents.has(node)));
      if (!survives && !turn.protected.has(stone)) {
        if (!settings.allowSuicide) continue;
        captured.add(vertex);
        for (const group of connectedOwn) {
          for (const node of group.members) captured.add(node);
        }
      }
      // Goes evaluates repetition before clearing groups that were already without liberties.
      if (repeats(vertex, stone, captured)) continue;
      for (const group of earlyOwn) {
        if (![...group.opposing].some(node => captured.has(node) || earlyOpponents.has(node))) {
          for (const node of group.members) captured.add(node);
        }
      }
      for (const node of earlyOpponents) captured.add(node);
      if (settings.forbiddenGroupSize && !captured.has(vertex)) {
        const size = connectedOwn.reduce((total, group) => total + group.members.length, 1);
        if (size === settings.forbiddenGroupSize) continue;
      }
      placements.push({ stone, vertex, captures: [...captured].sort((a, b) => a - b) });
    }
  }
  return { placements, passCaptures };
}
