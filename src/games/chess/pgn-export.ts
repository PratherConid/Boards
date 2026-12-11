import { outcomeOf } from "../../core/rules.js";
import type { OpenGame, SavedGame } from "../catalog.js";
import { exchangeLines } from "../record-lines.js";
import type { PgnResult } from "./pgn.js";
import { isStandardBoard, parseFen, standardDimensions, startFen } from "./position.js";
import { startingFen960 } from "./starting-960.js";

export function canExportPgn(config: SavedGame["config"]): config is Extract<SavedGame["config"], { game: "chess" }> {
  return config.game === "chess" && config.variant !== "hexagonal" && isStandardBoard(config.dimensions ?? standardDimensions);
}

function wrap(tokens: readonly string[]): string {
  const rows: string[] = [];
  let line = "";
  for (const text of tokens) {
    const separator = line && !line.endsWith("(") && text !== ")" ? " " : "";
    if (line.length + separator.length + text.length > 79 && text !== ")") {
      rows.push(line);
      line = text;
    } else line += separator + text;
  }
  if (line) rows.push(line);
  return rows.join("\n");
}

type Task = string | { node: number; first: boolean; siblings: boolean };

export function exportPgn(
  game: OpenGame, record: Pick<SavedGame, "config" | "title" | "head">, players?: readonly (string | null)[],
): string {
  const { config, title, head } = record;
  if (!canExportPgn(config)) throw new Error("PGN export supports standard Chess and Chess960.");
  const randomized = config.variant === "chess960";
  const fen = config.fen || (randomized ? startingFen960(config.number ?? 518) : undefined);
  const initial = parseFen(fen ?? startFen, standardDimensions, config.variant);
  const firstActor = initial.side === 1 ? 0 : 1;
  const lines = exchangeLines(game, head, event => event.kind === "move" && !event.move.fields.command);
  const finish = game.view(lines.terminal).result;
  const result: PgnResult = !finish ? "*" : outcomeOf(finish) !== "win" ? "1/2-1/2" : finish.winners[0] === 0 ? "1-0" : "0-1";
  const tags = [
    ["Event", title || "?"], ["Site", "?"], ["Date", "????.??.??"], ["Round", "?"],
    ["White", players?.[0] ?? "?"], ["Black", players?.[1] ?? "?"], ["Result", result],
  ];
  if (fen && (randomized || fen.trim() !== startFen)) tags.push(["SetUp", "1"], ["FEN", fen.trim()]);
  if (randomized) tags.push(["Variant", "Chess960"]);
  if (finish?.kind === "timeout") tags.push(["Termination", "time forfeit"]);

  const tokens: string[] = [];
  const first = lines.children(0)[0];
  const tasks: Task[] = first === undefined ? [] : [{ node: first, first: true, siblings: true }];
  while (tasks.length) {
    const item = tasks.pop()!;
    if (typeof item === "string") { tokens.push(item); continue; }
    const { node, first, siblings } = item;
    const entry = game.describe(node);
    const parent = entry.parent!;
    const alternatives = siblings ? lines.children(parent).filter(id => id !== node) : [];
    const offset = firstActor + game.view(parent).ply;
    if (first || offset % 2 === 0) tokens.push(`${initial.fullmove + Math.floor(offset / 2)}${offset % 2 === 0 ? "." : "..."}`);
    tokens.push(entry.label);
    const next = lines.children(node)[0];
    if (next !== undefined) tasks.push({ node: next, first: alternatives.length > 0, siblings: true });
    for (const alternate of alternatives.reverse()) tasks.push(")", { node: alternate, first: true, siblings: false }, "(");
  }
  tokens.push(result);
  return tags.map(([key, value]) => `[${key} "${value.replace(/[\r\n\t]+/g, " ").replace(/[\\"]/g, "\\$&")}"]`).join("\n")
    + "\n\n" + wrap(tokens) + "\n";
}
