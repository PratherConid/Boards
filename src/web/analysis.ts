import { hasPolicy, type EvaluatedMove, type Evaluation, type SearchScore } from "../ai/protocol.js";
import { finishLabel } from "../core/move.js";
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

const percent = (value: number) => (100 * value).toFixed(1) + "%";

function positionScore({ unit, value, bound }: SearchScore) {
  const prefix = bound === "lower" ? "≥" : bound === "upper" ? "≤" : "";
  if (unit === "mate") return prefix + (value > 0 ? "Mate in " : "Mated in ") + Math.abs(value);
  return prefix + score(value / 100);
}

type Column = readonly [string, (move: EvaluatedMove) => string | undefined];

function estimates(actor: string, report: Evaluation) {
  const result = document.createDocumentFragment();
  const summary = [actor + " to move"];
  if (report.winrate !== undefined) summary.push(percent(report.winrate) + " win rate");
  if (report.scoreLead !== undefined) summary.push(score(report.scoreLead) + " points");
  if (report.score) summary.push(positionScore(report.score) + (report.score.unit === "centipawns" ? " pawns" : ""));
  if (report.depth !== undefined) summary.push("Depth " + report.depth);
  if (report.nodes !== undefined) summary.push(report.nodes.toLocaleString() + " nodes");
  result.append(label("p", summary.join(" · "), "ai-values"));
  if (report.scoreStdev !== undefined) {
    result.append(label("p", "Score standard deviation · " + report.scoreStdev.toFixed(2) + " points", "panel-note"));
  }
  const moves = report.candidates;
  function metrics(items: readonly Column[]) {
    const available = items.filter(([, read]) => moves.some(move => read(move) !== undefined));
    if (!available.length) return;
    return table(["Move", ...available.map(([name]) => name)], moves.map(move =>
      [move.label, ...available.map(([, read]) => read(move) ?? "—")]));
  }
  const main = metrics([
    ["Visits", move => move.visits?.toString()],
    ["Win", move => move.winrate === undefined ? undefined : percent(move.winrate)],
    ["Lead", move => move.scoreLead === undefined ? undefined : score(move.scoreLead)],
    ["Score", move => move.score && positionScore(move.score)],
    ["Depth", move => move.depth?.toString()],
  ]);
  if (main) result.append(main);
  const extra = metrics([
    ["Prior", move => move.prior === undefined ? undefined : percent(move.prior)],
    ["Score SD", move => move.scoreStdev?.toFixed(2)],
  ]);
  if (extra) {
    const details = document.createElement("details");
    details.append(label("summary", "Move estimates"), extra);
    if (main) result.append(details);
    else result.append(extra);
  }
  const lines = moves.flatMap(move => move.pv?.length ? [move.pv.join(" → ")] : []);
  if (lines.length) {
    const details = document.createElement("details");
    details.append(label("summary", "Suggested lines"), ...lines.map(line => label("p", line, "ai-line")));
    result.append(details);
  }
  return result;
}

export function showAnalysis(game: OpenGame, node: number, draft: readonly number[], report: Evaluation) {
  const { info } = game;
  const actor = game.actor(node)!;
  if (!hasPolicy(report)) return estimates(info.seats[actor], report);
  const values = report.values.map((v, seat) => info.seats[seat] + " " + score(v));
  const result = document.createDocumentFragment();
  if (report.recovery) {
    result.append(label("p", "After repeated retries the AI will play " + report.recovery.label + ".", "panel-note"));
  }
  result.append(label("p", values.join(" · "), "ai-values"));
  if (report.scores) {
    const points = report.scores.map((v, seat) => info.seats[seat] + " " + v.toFixed(2));
    result.append(label("p", "Estimated scores · " + points.join(" · "), "ai-values"));
  }
  const moves = report.candidates.slice(0, 10);
  const showScores = moves.some(c => c.scores);
  const columns = ["Move", "Visits", "Value"];
  if (showScores) columns.push("Score");
  result.append(
    label("p", "Values range from −1 to +1. Higher is better for that seat. Moves show the acting player's estimates.", "panel-note"),
    table(columns, moves.map(c => {
      const row = [c.label, String(c.visits), c.winsNow ? "Win" : score(c.values[actor])];
      if (showScores) row.push(c.scores?.[actor].toFixed(2) ?? "—");
      return row;
    })));
  const actions = game.actions(node, draft);
  const names = new Map(actions.options.map(option => [option.action, option.label]));
  const finish = finishLabel(actions);
  if (finish !== null) names.set(actions.finish, finish);
  const next = [...report.policy].sort((a, b) => b.visits - a.visits || b.prior - a.prior);
  const details = document.createElement("details");
  details.append(label("summary", "Next actions"),
    table(["Action", "Visits", "Prior"], next.slice(0, 10).map(({ action, visits, prior }) =>
      [names.get(action) ?? info.board.vertices[action].label, String(visits), percent(prior)])));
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
