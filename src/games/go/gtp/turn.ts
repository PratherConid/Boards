import { wholeMoveIssue } from "../../../ai/capabilities.js";
import type { ExternalPosition, ExternalRunner } from "../../../ai/external.js";
import type { EngineReport, MoveEvaluation, ReportProgress, SearchRequest } from "../../../ai/protocol.js";
import { indexOfId } from "../../../core/id.js";
import { goProfiles } from "../../../core/views.generated.js";
import { pass } from "../../../core/move.js";
import { placeStone } from "../move.js";
import type { GtpEvaluation } from "./analysis.js";
import { inspectGtpGame, type GtpPosition } from "./compatibility.js";

export interface GtpTurn extends GtpPosition {
  readonly game: "go";
  readonly settings: SearchRequest<"gtp">["settings"];
  readonly operation: SearchRequest["operation"];
  readonly includeOwnership?: boolean;
  readonly stopAt?: number;
  readonly moves: readonly string[];
  readonly color: string;
}

/** Use the replayed branch's canonical events. No UI labels, Cleg source
 * or raw user input is ever interpolated into a protocol command. */
export async function gtpMove({ config, board, metadata, line, input }: ExternalPosition,
  request: Omit<SearchRequest<"gtp">, "config" | "line">,
  run: ExternalRunner<"gtp">, progress?: ReportProgress): Promise<EngineReport<"gtp">> {
  const { root, settings, stopAt, operation, includeOwnership } = request;
  if (config.game !== "go") throw new Error("GTP is only available for Go.");
  const issue = wholeMoveIssue(root.prefix);
  if (issue) throw new Error(issue);
  const setup = inspectGtpGame(metadata);
  if (!setup.position) throw new Error(setup.error);
  const { points, ownershipIndex } = setup.grid;
  const moves = line.map(event => {
    if (event.kind !== "move") throw new Error("GTP cannot replay this game event.");
    const { at } = event.move.fields;
    return goProfiles.colors[event.actor] + " " + (at?.kind === "vertex" ? points[indexOfId(at.id)] : "pass");
  });
  const sites = new Map(points.map((point, index) => [point, index]));
  function site(coordinate: string) {
    const point = coordinate.trim().toUpperCase();
    if (point === "PASS") return;
    if (point === "RESIGN") throw new Error("The engine resigned. Disable resignation in its configuration.");
    const index = sites.get(point);
    if (index === undefined) throw new Error("The GTP engine returned an invalid coordinate.");
    return index;
  }
  function choice(point: string) {
    const index = site(point);
    return input.validate(index === undefined ? pass : placeStone(index, root.actor + 1));
  }
  function label(point: string) {
    const index = site(point);
    return index === undefined ? "Pass" : board.vertices[index].label;
  }
  function translate({ candidates, ownership, ...stats }: GtpEvaluation): MoveEvaluation {
    const control = ownership?.length ? ownershipIndex.map(index => {
      const value = ownership[index];
      if (!value) return null;
      // Signed ownership is relative to the root actor. The board expects
      // a zero-based color and majority strength in [0.5, 1].
      return [value > 0 ? root.actor : 1 - root.actor, (1 + Math.abs(value)) / 2] as const;
    }) : undefined;
    return {
      ...stats,
      candidates: candidates.map(({ point, pv, ...estimates }) => ({
        ...choice(point), ...estimates, ...(pv ? { pv: pv.map(label) } : {}),
      })),
      ...(control ? { ownership: { points: control } } : {}),
    };
  }
  const result = await run({
    game: config.game, settings, stopAt, operation, includeOwnership, ...setup.position, moves, color: goProfiles.colors[root.actor],
  }, update => progress?.(translate(update)));
  const evaluation = result.evaluation && translate(result.evaluation);
  if (operation === "continuous" && evaluation) return { evaluation };
  if (!result.move) throw new Error("The GTP engine did not choose a move.");
  return { choice: choice(result.move), ...(evaluation ? { evaluation } : {}) };
}
