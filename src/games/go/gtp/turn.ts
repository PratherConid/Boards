import type { ExternalRunner } from "../../../ai/external.js";
import type { EngineReport, Evaluation, ReportProgress, SearchRequest } from "../../../ai/protocol.js";
import { indexOfId } from "../../../core/id.js";
import { pass } from "../../../core/move.js";
import type { OpenGame } from "../../catalog.js";
import type { KoRule } from "../config.js";
import { placeStone } from "../move.js";
import type { GtpEvaluation } from "./analysis.js";
import { gtpCompatibility } from "./compatibility.js";

export interface GtpTurn {
  readonly game: "go";
  readonly settings: SearchRequest<"gtp">["settings"];
  readonly operation: SearchRequest["operation"];
  readonly includeOwnership?: boolean;
  readonly stopAt?: number;
  readonly width: number;
  readonly height: number;
  readonly ko: KoRule;
  readonly komi: number;
  readonly initial: readonly string[];
  readonly moves: readonly string[];
  readonly color: string;
}

const color = (seat: number) => seat === 0 ? "B" : "W";

/** Use the replayed branch's canonical events. No UI labels, Cleg source
 * or raw user input is ever interpolated into a protocol command. */
export async function gtpMove({ game, node }: { game: OpenGame; node: number }, request: SearchRequest<"gtp">,
  run: ExternalRunner<"gtp">, progress?: ReportProgress): Promise<EngineReport<"gtp">> {
  const { config, line, root, settings, stopAt, operation, includeOwnership } = request;
  if (config.game !== "go") throw new Error("GTP is only available for Go.");
  if (root.prefix.length) throw new Error("Finish or cancel the current selection before requesting a GTP move.");
  const setup = gtpCompatibility(config.rules, game.info.board);
  if (setup.error) throw new Error(setup.error);
  const { width, height, points, ownershipIndex } = setup.grid;
  const initial = config.rules.setup?.flatMap((stone, i) => stone ? [color(stone - 1) + " " + points[i]] : []) ?? [];
  const moves = line.map(event => {
    if (event.kind !== "move") throw new Error("GTP cannot replay this game event.");
    const { at } = event.move.fields;
    return color(event.actor) + " " + (at?.kind === "vertex" ? points[indexOfId(at.id)] : "pass");
  });
  const sites = new Map(points.map((point, index) => [point, index]));
  function site(coordinate: string) {
    const point = coordinate.trim().toUpperCase();
    if (point === "PASS") return;
    if (point === "RESIGN") throw new Error("The engine resigned despite resignation being disabled.");
    const index = sites.get(point);
    if (index === undefined) throw new Error("The GTP engine returned an invalid coordinate.");
    return index;
  }
  function choice(point: string) {
    const index = site(point);
    return game.validate(node, index === undefined ? pass : placeStone(index, root.actor + 1));
  }
  function label(point: string) {
    const index = site(point);
    return index === undefined ? "Pass" : game.info.board.vertices[index].label;
  }
  function translate({ candidates, ownership, ...stats }: GtpEvaluation): Evaluation {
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
    game: config.game, settings, stopAt, operation, includeOwnership, width, height, ko: setup.ko, komi: setup.komi,
    initial, moves, color: color(root.actor),
  }, update => progress?.(translate(update)));
  const evaluation = result.evaluation && translate(result.evaluation);
  if (operation === "continuous" && evaluation) return { evaluation };
  if (!result.move) throw new Error("The GTP engine did not choose a move.");
  return { choice: choice(result.move), ...(evaluation ? { evaluation } : {}) };
}
