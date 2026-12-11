import type { GoPosition, GoSettings } from "./config.js";
import { regions } from "./regions.js";

export function scoreGo(position: GoPosition, settings: GoSettings) {
  const territory = position.stones.map(() => 0);
  const points = settings.stones.map(() => 0);
  for (const region of regions(position.stones, settings.board.neighbors)) {
    if (region.color !== 0) {
      if (settings.scoreRule === "stone" || settings.scoreRule === "area") points[region.color - 1] += region.members.length;
      continue;
    }
    const colors = new Set([...region.border].map(node => position.stones[node]));
    if (colors.size !== 1) continue;
    const [owner] = colors;
    for (const node of region.members) territory[node] = owner;
    if (settings.scoreRule !== "stone") points[owner - 1] += region.members.length;
  }
  const scores = settings.komi.map((komi, seat) => komi + (settings.scoreRule === "territory" ? position.captures[seat] : 0));
  for (const [stone, owners] of settings.owners.entries()) {
    for (const seat of owners) scores[seat] += points[stone];
  }
  return { scores, territory };
}
