import { wholeMoveIssue } from "../../../ai/capabilities.js";
import type { ExternalPosition, ExternalRunner } from "../../../ai/external.js";
import type { EngineReport, MoveEvaluation, ReportProgress, SearchRequest } from "../../../ai/protocol.js";
import type { MoveChoice } from "../../../core/move.js";
import type { UciEvaluation } from "./analysis.js";
import { uciChoice, uciMoves } from "./moves.js";
import { inspectUciGame, type UciPosition } from "./position.js";

export interface UciTurn extends UciPosition {
  readonly game: "chess";
  readonly settings: SearchRequest<"uci">["settings"];
  readonly operation: SearchRequest["operation"];
  readonly stopAt?: number;
  readonly moves: readonly string[];
}

export async function uciMove({ config, board, line, input }: ExternalPosition,
  request: Omit<SearchRequest<"uci">, "config" | "line">,
  run: ExternalRunner<"uci">, progress?: ReportProgress): Promise<EngineReport<"uci">> {
  const { root, settings, operation, stopAt } = request;
  if (config.game !== "chess") throw new Error("UCI is only available for chess.");
  const issue = wholeMoveIssue(root.prefix);
  if (issue) throw new Error(issue);
  const setup = inspectUciGame(config);
  if (!setup.position) throw new Error(setup.issue);
  const choices = new Map<string, MoveChoice>();
  function choice(move: string) {
    const cached = choices.get(move);
    if (cached) return cached;
    const validated = uciChoice(input, move);
    choices.set(move, validated);
    return validated;
  }
  function translate({ lines, ...stats }: UciEvaluation): MoveEvaluation {
    const candidates = lines.flatMap(({ pv, ...estimates }) =>
      pv?.length ? [{ ...choice(pv[0]), ...estimates, pv }] : []);
    return { ...stats, candidates };
  }
  const result = await run({
    game: config.game, settings, operation, stopAt, ...setup.position, moves: uciMoves(board, line),
  }, update => progress?.(translate(update)));
  const evaluation = result.evaluation && translate(result.evaluation);
  // Weaker play can deliberately choose a move outside the displayed lines.
  return { choice: choice(result.move), ...(evaluation && { evaluation }) };
}
