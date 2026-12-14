import { gameRecordHeader, prepareGame, type OpenGame, type SavedGame } from "../catalog.js";

export type PgnResult = "1-0" | "0-1" | "1/2-1/2" | "*";

function resultOf(text: string): PgnResult | undefined {
  return text === "1-0" || text === "0-1" || text === "1/2-1/2" || text === "*" ? text : undefined;
}

function finish(game: OpenGame, head: number, result: PgnResult | undefined, termination?: string): number {
  if (!result || result === "*") return head;
  const winner = result === "1-0" ? 0 : result === "0-1" ? 1 : undefined;
  const winners = winner === undefined ? [] : [winner];
  const calculated = game.view(head).result;
  if (calculated) {
    if (calculated.winners.length === winners.length && calculated.winners[0] === winners[0]) return head;
    throw new Error("The PGN result conflicts with the final Chess position.");
  }
  const timedOut = termination?.toLowerCase() === "time forfeit";
  const reason = timedOut ? "Recorded time forfeit"
    : winner === undefined ? "Recorded draw" : "Recorded win";
  return game.recordResult(head, { kind: timedOut ? "timeout" : "recorded", winners, reason });
}

interface Line {
  readonly start: number;
  head: number;
  result?: PgnResult;
}

export function importPgn(input: string, fallbackTitle: string): SavedGame {
  const source = input.replace(/^%[^\r\n]*/gm, "").trim();
  const tags = new Map<string, string>();
  const tag = /\s*\[\s*([A-Za-z0-9_]+)\s+"((?:[^"\\\r\n]|\\["\\])*)"\s*\]/y;
  let cursor = 0;
  while (true) {
    const match = tag.exec(source);
    if (!match) break;
    cursor = tag.lastIndex;
    const [, name, value] = match;
    if (tags.has(name)) throw new Error(`Duplicate PGN tag ${name}.`);
    tags.set(name, value.replace(/\\(["\\])/g, "$1"));
  }
  const variant = tags.get("Variant")?.trim().toLowerCase();
  const fen = tags.get("FEN");
  const randomized = variant === "chess960" || variant === "fischer random" || variant === "fischerandom";
  if (variant && !randomized && variant !== "standard" && variant !== "chess" && variant !== "from position") {
    throw new Error("This PGN uses an unsupported Chess variant.");
  }
  if ((randomized || tags.get("SetUp") === "1") && !fen) throw new Error("This PGN needs a starting FEN.");
  const limits = tags.get("BoardsDrawLimits");
  const counts = limits?.trim().match(/^(\d+)\s+(\d+)$/);
  if (limits !== undefined && !counts) throw new Error("BoardsDrawLimits needs the claim and automatic draw limits.");
  const { config, game } = prepareGame({
    game: "chess", ...(fen && { fen }), ...(randomized && { variant: "chess960" }),
    drawLimits: counts ? { claim: Number(counts[1]), automatic: Number(counts[2]) } : undefined,
  });
  const main: Line = { start: 0, head: 0 };
  const lines = [main];
  const token = /\s+|\{[^}]*\}|;[^\r\n]*|\$\d+|\d+\.+|[()]|[^\s{};()[\]$]+/y;
  while (cursor < source.length) {
    token.lastIndex = cursor;
    const match = token.exec(source);
    if (!match) throw new Error(`Invalid PGN movetext near ${source.slice(cursor, cursor + 20)}.`);
    cursor = token.lastIndex;
    const text = match[0];
    if (/^(?:\s|[{$;]|\d+\.+$)/.test(text) || /^\.{1,3}$/.test(text) || /^e\.p\.$/i.test(text)) continue;
    const line = lines.at(-1)!;
    if (text === ")") {
      if (lines.length === 1 || line.head === line.start) throw new Error("Invalid PGN variation.");
      finish(game, line.head, line.result);
      lines.pop();
      continue;
    }
    if (line.result) throw new Error("Import one PGN game at a time and put each result at the end of its line.");
    if (text === "(") {
      const start = game.describe(line.head).parent;
      if (start === null || line.head === line.start) throw new Error("A PGN variation needs a preceding move.");
      lines.push({ start, head: start });
    } else {
      const result = resultOf(text);
      if (result) line.result = result;
      else line.head = game.branch(line.head, game.readNotation(line.head, text), { reuseContinuation: false });
    }
  }
  if (lines.length !== 1) throw new Error("The PGN has an unclosed variation.");
  const tagged = tags.get("Result");
  const declared = tagged === undefined ? undefined : resultOf(tagged);
  if (tagged !== undefined && (!declared || (main.result && declared !== main.result))) {
    throw new Error("The PGN has conflicting or invalid results.");
  }
  const event = tags.get("Event");
  const players = [tags.get("White"), tags.get("Black")].filter(name => name && name !== "?");
  const title = (event && event !== "?" ? event : players.join(" vs ") || fallbackTitle).slice(0, 80);
  const head = finish(game, main.head, main.result ?? declared, tags.get("Termination"));
  return { ...gameRecordHeader(game, config, title, head), tree: game.record() };
}
