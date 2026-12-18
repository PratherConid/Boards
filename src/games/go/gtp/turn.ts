import type { SearchRequest, ChosenMove } from "../../../ai/protocol.js";
import { indexOfId } from "../../../core/id.js";
import { pass } from "../../../core/move.js";
import type { OpenGame } from "../../catalog.js";
import type { KoRule } from "../config.js";
import { placeStone } from "../move.js";
import { gtpCompatibility } from "./compatibility.js";

export interface GtpTurn {
  readonly game: "go";
  readonly settings: SearchRequest<"gtp">["settings"];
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
  play: (turn: GtpTurn) => Promise<string>): Promise<ChosenMove> {
  const { config, line, root, settings, stopAt } = request;
  if (config.game !== "go") throw new Error("GTP is only available for Go.");
  if (root.prefix.length) throw new Error("Finish or cancel the current selection before requesting a GTP move.");
  const setup = gtpCompatibility(config.rules, game.info.board);
  if (setup.error) throw new Error(setup.error);
  const { width, height, points } = setup.grid;
  const initial = config.rules.setup?.flatMap((stone, i) => stone ? [color(stone - 1) + " " + points[i]] : []) ?? [];
  const moves = line.map(event => {
    if (event.kind !== "move") throw new Error("GTP cannot replay this game event.");
    const { at } = event.move.fields;
    return color(event.actor) + " " + (at?.kind === "vertex" ? points[indexOfId(at.id)] : "pass");
  });
  const reply = await play({ game: config.game, settings, stopAt, width, height, ko: setup.ko, komi: setup.komi,
    initial, moves, color: color(root.actor) });
  const point = reply.trim().toUpperCase();
  const site = points.indexOf(point);
  if (point === "RESIGN") throw new Error("The engine resigned despite resignation being disabled.");
  if (site < 0 && point !== "PASS") throw new Error("The GTP engine returned an invalid coordinate.");
  const move = site < 0 ? pass : placeStone(site, root.actor + 1);
  return { choice: game.validate(node, move) };
}
