import { kataSnapshot, type GtpEvaluation, type GtpResult } from "./analysis.js";
import { rootFields, type AnalysisCommand, type GtpPlan } from "./capabilities.js";
import { gtpPositionIssue } from "./compatibility.js";
import type { Gtp } from "./protocol.js";
import type { GtpTurn } from "./turn.js";

const maxSearchMs = 60_000;

async function replay(gtp: Gtp, plan: GtpPlan, turn: GtpTurn) {
  if (await gtp.command("protocol_version") !== "2") throw new Error("Boards requires GTP version 2.");
  const { width, height, initial } = turn;
  const size = width === height ? `boardsize ${width}` : `rectangular_boardsize ${width} ${height}`;
  await gtp.command(size, () => `The GTP engine rejected the ${width}×${height} board. Check its configured sizes.`);
  await gtp.command("clear_board");
  if (plan.setRules) {
    const rules = {
      ko: turn.ko.toUpperCase(), scoring: turn.scoring.toUpperCase(), suicide: turn.suicide,
      tax: "NONE", hasButton: false, whiteHandicapBonus: "0", friendlyPassOk: false,
    };
    await gtp.command("kata-set-rules " + JSON.stringify(rules));
  }
  await gtp.command("komi " + turn.komi);
  if (initial.length) await gtp.command("set_position " + initial.join(" "));
  for (const move of turn.moves) await gtp.command("play " + move);
  if (plan.capabilities.visits) await gtp.command("kata-set-param maxVisits " + turn.settings.visits);
  if (plan.setTime) {
    const remaining = (turn.stopAt ?? Infinity) - Date.now();
    await gtp.command("kata-set-param maxTime " + Math.min(maxSearchMs, Math.max(1, remaining)) / 1000);
  }
}

/** Reject an incompatible turn before leasing or starting a process. Only
 * the commands selected at installation time can run on that process. */
export function prepareGtpSearch(plan: GtpPlan, turn: GtpTurn, progress?: (update: GtpEvaluation) => void) {
  const issue = gtpPositionIssue(turn, plan.capabilities, turn.settings.gnuGoMonteCarlo);
  if (issue) throw new Error(issue);
  const command = plan.search[turn.operation];
  if (!command) throw new Error("This engine does not support the requested operation.");
  return async (gtp: Gtp): Promise<GtpResult> => {
    await replay(gtp, plan, turn);
    if (command === "genmove") return { move: await gtp.command("genmove " + turn.color) };
    return analyze(gtp, command, plan, turn, progress);
  };
}

/** The kata-* analysis extensions share a reply format. Bounded commands
 * end with a play line. Streaming ends after we send a blank line. */
async function analyze(gtp: Gtp, command: AnalysisCommand, plan: GtpPlan, turn: GtpTurn,
  progress?: (update: GtpEvaluation) => void): Promise<GtpResult> {
  const continuous = command === "kata-analyze";
  const fields = plan.capabilities.evaluation.filter(key => key !== "ownership" || turn.includeOwnership);
  const options = [command, turn.color, "minmoves 1", "maxmoves 10"];
  if (continuous) options.push("interval 10");
  const target = continuous ? turn.settings.visits : undefined;
  if (target !== undefined || rootFields.some(key => fields.includes(key))) options.push("rootInfo true");
  if (fields.includes("ownership")) options.push("ownership true");
  let evaluation: GtpEvaluation | undefined;
  let move: string | undefined;
  const until = Math.min(turn.stopAt ?? Infinity, Date.now() + maxSearchMs);
  await gtp.lines(options.join(" "), (line, stop) => {
    if (move) throw new Error("Unexpected output after the GTP move.");
    if (!continuous && line.startsWith("play ")) {
      move = line.slice(5).trim();
      return;
    }
    if (!line.startsWith("info ")) throw new Error("Malformed GTP analysis.");
    if (!fields.length && !continuous) return;
    const snapshot = kataSnapshot(line, fields, turn.width * turn.height);
    evaluation = snapshot.evaluation;
    if (!continuous) return;
    if (target !== undefined) {
      if (snapshot.total === undefined) throw new Error("Live analysis requires a root visit count.");
      if (snapshot.total >= target) return stop();
    }
    if (Date.now() >= until) stop();
    else progress?.(evaluation);
  });
  if (continuous && !evaluation) throw new Error("The engine returned no analysis.");
  if (!continuous && !move) throw new Error("The engine did not select a move.");
  return { move, evaluation };
}
