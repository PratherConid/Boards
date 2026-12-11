import type { BoardGraph } from "../../core/board.js";
import type { OpenGame, SavedGame } from "../catalog.js";
import { exchangeLines } from "../record-lines.js";
import { defaultStoneOwners, type GoConfig } from "./config.js";
import { sgfCoordinates } from "./sgf.js";

function sgfBoard(board: BoardGraph) {
  const points = board.vertices.map(({ position }) => position);
  if (!points.every(point => point.length === 2)) return undefined;
  const left = Math.min(...points.map(([x]) => x)), top = Math.max(...points.map(([, y]) => y));
  const files = points.map(([x]) => x - left), ranks = points.map(([, y]) => top - y);
  if (!files.every(Number.isSafeInteger) || !ranks.every(Number.isSafeInteger)) return undefined;
  const width = Math.max(...files) + 1, height = Math.max(...ranks) + 1;
  if (width > 52 || height > 52 || width * height !== points.length) return undefined;
  if (board.edges.length !== (width - 1) * height + width * (height - 1) || board.edges.some(([a, b]) =>
    Math.abs(files[a] - files[b]) + Math.abs(ranks[a] - ranks[b]) !== 1)) return undefined;
  const labels = files.map((file, id) => sgfCoordinates[file] + sgfCoordinates[ranks[id]]);
  return new Set(labels).size === labels.length ? { width, height, labels } : undefined;
}

function ruleName(rules: GoConfig): string | undefined {
  if (rules.seats.length !== 2 || rules.stones.length !== 2 || rules.turns.length !== 2 || rules.turns[0].player === rules.turns[1].player
      || rules.turns.some(turn => turn.stones.length !== 1 || turn.stones[0] !== turn.player + 1 || turn.friendly?.length || turn.protected?.length)
      || rules.forcedPassOnly || rules.forbiddenGroupSize || rules.maxPlies != null || rules.globalLimits?.some(limit => limit !== null)
      || rules.playerLimits?.some(row => row.some(limit => limit !== null))) return undefined;
  if (!defaultStoneOwners(rules).every((seats, color) => seats.length === 1 && seats[0] === color)) return undefined;
  const { koRule = "situational", scoreRule = "area", allowSuicide } = rules;
  if (scoreRule === "territory" && koRule === "simple" && !allowSuicide) return "Japanese";
  if (scoreRule !== "area") return undefined;
  if (allowSuicide) return koRule === "positional" ? "Tromp-Taylor" : koRule === "situational" ? "New Zealand" : undefined;
  return koRule === "positional" ? "Chinese" : koRule === "simple" ? "Boards simple ko" : "Boards situational superko";
}

function profile(game: OpenGame, config: SavedGame["config"]) {
  if (config.game !== "go" || game.info.board.vertices.length > 52 ** 2) return undefined;
  const board = sgfBoard(game.info.board);
  const name = ruleName(config.rules);
  const komi = (config.rules.komi?.[1] ?? 0) - (config.rules.komi?.[0] ?? 0);
  if (!board || !name || !/^-?\d+(\.\d+)?$/.test(String(komi))) return undefined;
  return { ...board, name, komi, rules: config.rules };
}

export function canExportSgf(game: OpenGame, config: SavedGame["config"]): boolean {
  return !!profile(game, config);
}

function sgfResult(game: OpenGame, node: number): string | undefined {
  const { result, scores } = game.view(node);
  if (!result) return undefined;
  if (!result.winners.length) return "0";
  const side = result.winners[0] === 0 ? "B" : "W";
  const reason = result.reason.toLowerCase();
  const recordedMargin = / by ([\d.]+) points$/.exec(reason)?.[1];
  const margin = scores ? String(Math.abs(scores[0] - scores[1])) : "";
  const suffix = reason.includes("resign") ? "R" : reason.includes("time") ? "T" : reason.includes("forfeit") ? "F"
    : recordedMargin ?? (/^\d+(\.\d+)?$/.test(margin) ? margin : "");
  return `${side}+${suffix}`;
}

const escape = (text: string) => text.replace(/[\r\n\t]+/g, " ").replace(/[\\\]]/g, "\\$&");

export function exportSgf(
  game: OpenGame, record: Pick<SavedGame, "config" | "title" | "head">, players?: readonly (string | null)[],
): string {
  const board = profile(game, record.config);
  if (!board) throw new Error("SGF export supports rectangular Go with two alternating colors and a compatible rule profile.");
  const { width, height, labels, name, komi, rules } = board;
  const lines = exchangeLines(game, record.head, event => event.kind === "move");
  const result = sgfResult(game, lines.terminal);
  const header = ["(;GM[1]FF[4]CA[UTF-8]", `SZ[${width === height ? width : `${width}:${height}`}]`, `RU[${name}]KM[${komi}]`];
  if (record.title) header.push(`GN[${escape(record.title)}]`);
  if (players?.[0]) header.push(`PB[${escape(players[0])}]`);
  if (players?.[1]) header.push(`PW[${escape(players[1])}]`);
  if (rules.turns[0].player === 1) header.push("PL[W]");
  if (result) header.push(`RE[${result}]`);
  for (const [color, key] of [[1, "AB"], [2, "AW"]] as const) {
    const list = rules.setup?.flatMap((stone, at) => stone === color ? [`[${labels[at]}]`] : []);
    if (list?.length) header.push(key + list.join(""));
  }

  const work: (number | string)[] = [0];
  const chunks = [header.join("")];
  while (work.length) {
    const node = work.pop()!;
    if (typeof node === "string") { chunks.push(node); continue; }
    const move = lines.event(node);
    if (move?.kind === "move") {
      const at = move.move.fields.at;
      chunks.push(`;${move.actor === 0 ? "B" : "W"}[${at?.kind === "vertex" ? labels[at.id] : ""}]`);
    }
    const children = lines.children(node);
    if (children.length === 1) work.push(children[0]);
    else for (const branch of [...children].reverse()) work.push(")", branch, "\n(");
  }
  return chunks.join("") + ")\n";
}
