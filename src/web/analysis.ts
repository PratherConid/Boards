import type { Analysis } from "../ai/protocol.js";
import type { OpenGame } from "../games/catalog.js";
import { label } from "./dom.js";

function score(value: number) {
  if (Math.abs(value) < .005) return "0.00";
  return (value > 0 ? "+" : "") + value.toFixed(2);
}

function table(names: string[], rows: string[][]) {
  const table = document.createElement("table");
  const header = table.createTHead().insertRow();
  for (const name of names) header.append(label("th", name));
  const body = table.createTBody();
  for (const cells of rows) {
    const row = body.insertRow();
    for (const text of cells) row.insertCell().textContent = text;
  }
  return table;
}

export function showAnalysis(game: OpenGame, node: number, draft: readonly number[], report: Analysis) {
  const { info } = game;
  const actor = game.actor(node)!;
  const values = report.values.map((v, seat) => info.seats[seat] + " " + score(v));
  const result = document.createDocumentFragment();
  if (report.recovery) {
    result.append(label("p", "After repeated retries the AI will play " + report.recovery.label + ".", "panel-note"));
  }
  result.append(label("p", values.join(" · "), "ai-values"),
    label("p", "Values range from −1 (loss) to +1 (win). Moves show the acting player's estimate.", "panel-note"),
    table(["Move", "Visits", "Value"], report.candidates.slice(0, 10)
      .map(c => [c.label, String(c.visits), c.winsNow ? "Win" : score(c.values[actor])])));
  const actions = game.actions(node, draft);
  const names = new Map(actions.options.map(option => [option.action, option.label]));
  names.set(actions.finish, actions.finishLabel);
  const next = [...report.policy].sort((a, b) => b.visits - a.visits || b.prior - a.prior);
  const details = document.createElement("details");
  details.append(label("summary", "Next actions"),
    table(["Action", "Visits", "Prior"], next.slice(0, 10).map(({ action, visits, prior }) =>
      [names.get(action) ?? info.board.vertices[action].label, String(visits), (prior * 100).toFixed(1) + "%"])));
  result.append(details);
  if (report.line.length > 1) {
    const line = document.createElement("details");
    line.append(label("summary", "Suggested line"),
      table(["Seat", "Move", "Visits"], report.line.map(step => {
        const seat = info.seats[step.actor];
        const move = step.label.startsWith(seat + " ") ? step.label.slice(seat.length + 1) : step.label;
        return [seat, move, String(step.visits)];
      })));
    result.append(line);
  }
  return result;
}
