import type { PositionView } from "../../../core/rules.js";
import { detailRow, disclosure, label } from "../../../web/dom.js";
import type { GoDefinition } from "../config.js";
import { stoneMarker } from "./stone.js";

type Rules = GoDefinition["rules"];

function markers(rules: Rules, stones: readonly number[]) {
  const group = label("span", "", "go-stones");
  for (const stone of stones) group.append(stoneMarker(rules.stones, stone));
  return group;
}

function schedule(rules: Rules, seats: readonly string[]) {
  const list = label("ol", "", "go-schedule");
  for (const turn of rules.turns) {
    const item = label("li", "");
    const row = label("div", "", "go-line");
    row.append(label("strong", seats[turn.player]),
      turn.stones.length ? markers(rules, turn.stones) : "Pass only");
    item.append(row);
    for (const [name, stones] of [["Protected", turn.protected], ["Friendly", turn.friendly]] as const) {
      if (!stones.length) continue;
      const detail = label("div", name, "go-line");
      detail.append(markers(rules, stones));
      item.append(detail);
    }
    list.append(item);
  }
  return list;
}

function placed(used: number, limit: number | null) {
  return `${used} / ${limit ?? "∞"}`;
}

/** Prepare the repeating schedule and scoring map once. Only the highlighted
 * turn, current counts and legal color preview follow the reviewed position. */
export function goStatus(rules: Rules, seats: readonly string[]) {
  const panel = label("div", "", "go-status");
  const turns = schedule(rules, seats);
  const stoneColors = disclosure("Stone colors");
  panel.append(disclosure("Turn cycle", turns), stoneColors);
  // A seat can score for zero, one or several colors. Only a single color
  // can be represented by a single dot in the seat roster.
  const scoring = seats.map(() => new Array<string>());
  rules.stoneOwners.forEach((owners, i) => {
    for (const seat of owners) scoring[seat].push(rules.stones[i]);
  });
  const scoreColors = scoring.map(colors => colors.length === 1 ? colors[0] : undefined);
  const players = rules.stones.map(() => new Set<number>());
  for (const turn of rules.turns) {
    for (const stone of turn.stones) players[stone - 1].add(turn.player);
  }
  const colors = rules.stones.map((_, i) => {
    const group = label("div", "", "go-color");
    const heading = label("div", "", "go-line");
    const owners = rules.stoneOwners[i].map(seat => seats[seat]);
    heading.append(stoneMarker(rules.stones, i + 1), owners.length ? `Scores for ${owners.join(", ")}` : "No scoring seats");
    const stats = label("dl", "");
    const stones = detailRow(stats, "Stones");
    const territory = detailRow(stats, "Territory");
    const global = detailRow(stats, "Placed globally");
    const limits = rules.playerLimits[i].flatMap((limit, seat) => {
      if (limit === null && !players[i].has(seat)) return [];
      const value = detailRow(stats, `Placed by ${seats[seat]}`);
      return { seat, limit, value };
    });
    group.append(heading, stats);
    stoneColors.append(group);
    return { stones, territory, global, limits };
  });

  let current: Element | undefined;
  function update(position: PositionView) {
    if (position.game !== "go") throw new Error("Expected a Go position.");
    const { counts, totals, placements, playable } = position.details;
    for (const [i, row] of colors.entries()) {
      row.stones.textContent = String(counts[i].stones);
      row.territory.textContent = String(counts[i].territory);
      row.global.textContent = placed(totals[i], rules.globalLimits[i]);
      for (const { seat, limit, value } of row.limits) {
        value.textContent = placed(placements[i][seat], limit);
      }
    }
    const index = position.ply % rules.turns.length;
    const next = position.result ? undefined : turns.children[index];
    if (current !== next) {
      current?.removeAttribute("aria-current");
      current = next;
      current?.setAttribute("aria-current", "step");
    }
    if (position.actor === null) return;
    const choices = rules.turns[index].stones.filter(stone => playable[stone - 1]);
    return choices.length ? markers(rules, choices) : label("span", "Pass only");
  }
  return { panel, boardProgram: rules.cleg?.source, scoreColors, update };
}
