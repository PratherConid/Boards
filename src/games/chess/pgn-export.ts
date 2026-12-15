import { outcomeOf } from "../../core/rules.js";
import type { OpenGame, SavedGame } from "../catalog.js";
import { exchangeLines } from "../record-lines.js";
import type { PgnResult } from "./pgn.js";
import { chessDefaults, chessRules, customChessPrograms, type ChessGameConfig } from "./rules.js";

type PgnConfig = Extract<ChessGameConfig, { variant?: "standard" | "chess960" }>;

export function canExportPgn(config: SavedGame["config"]): config is PgnConfig {
  return config.game === "chess" && config.checkAttackOnKing !== false && !config.palaceCenters && !customChessPrograms(config)
    && (config.variant === undefined || config.variant === "standard" || config.variant === "chess960")
    && (!config.fen || /^[pnbrqk1-8/]+$/i.test(config.fen.trim().split(/\s+/, 1)[0]));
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

let standardStart: string | undefined;

type Task = string | { node: number; first: boolean; siblings: boolean };

export function exportPgn(
  game: OpenGame, record: Pick<SavedGame, "config" | "title" | "head">, players?: readonly (string | null)[],
): string {
  const { config, title, head } = record;
  if (!canExportPgn(config)) throw new Error("PGN export requires standard Chess or Chess960 with standard pieces, default movement rules and Check Attack on King enabled.");
  const chess960 = config.variant === "chess960";
  const startFen = standardStart ??= chessRules().resolved.fen!;
  const fen = config.fen ?? (chess960 || config.seed !== undefined ? chessRules(config).resolved.fen! : startFen);
  // The engine validates the FEN when it opens the game. PGN only needs the initial turn number.
  const [, side, , , , fullmove] = fen.split(/\s+/);
  const firstActor = side === "w" ? 0 : 1;
  const lines = exchangeLines(game, head, event => event.kind === "move" && !event.move.fields.command);
  const finish = game.view(lines.terminal).result;
  const result: PgnResult = !finish ? "*" : outcomeOf(finish) !== "win" ? "1/2-1/2" : finish.winners[0] === 0 ? "1-0" : "0-1";
  const tags = [
    ["Event", title || "?"], ["Site", "?"], ["Date", "????.??.??"], ["Round", "?"],
    ["White", players?.[0] ?? "?"], ["Black", players?.[1] ?? "?"], ["Result", result],
  ];
  if (fen && (chess960 || fen.trim() !== startFen)) tags.push(["SetUp", "1"], ["FEN", fen.trim()]);
  if (chess960) tags.push(["Variant", "Chess960"]);
  const defaults = chessDefaults().drawLimits;
  const { claim = defaults.claim, automatic = defaults.automatic } = config.drawLimits ?? {};
  if (claim !== defaults.claim || automatic !== defaults.automatic) {
    tags.push(["BoardsDrawLimits", `${claim} ${automatic}`]);
  }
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
    if (first || offset % 2 === 0) tokens.push(`${Number(fullmove) + Math.floor(offset / 2)}${offset % 2 === 0 ? "." : "..."}`);
    tokens.push(entry.label);
    const next = lines.children(node)[0];
    if (next !== undefined) tasks.push({ node: next, first: alternatives.length > 0, siblings: true });
    for (const alternate of alternatives.reverse()) tasks.push(")", { node: alternate, first: true, siblings: false }, "(");
  }
  tokens.push(result);
  return tags.map(([key, value]) => `[${key} "${value.replace(/[\r\n\t]+/g, " ").replace(/[\\"]/g, "\\$&")}"]`).join("\n")
    + "\n\n" + wrap(tokens) + "\n";
}
