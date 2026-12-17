import { pass, type Move } from "../../core/move.js";
import { placeStone } from "./move.js";
import type { GameResult } from "../../core/rules.js";
import { gameRecordHeader, prepareGame, type SavedGame } from "../catalog.js";
import { goRectangle, rectangleSource, standardGoOptions } from "./config.js";
import { readSgfTree, type SgfNode } from "./sgf-tree.js";

export const sgfCoordinates = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ";

function single(node: SgfNode, key: string): string | undefined {
  const values = node.properties.get(key);
  if (values && values.length !== 1) throw new Error(`SGF property ${key} needs one value.`);
  return values?.[0];
}

function point(raw: string, width: number, height: number): [number, number] {
  const x = sgfCoordinates.indexOf(raw[0] ?? "?");
  const y = sgfCoordinates.indexOf(raw[1] ?? "?");
  if (raw.length !== 2 || x < 0 || y < 0 || x >= width || y >= height) throw new Error(`SGF point ${raw} is outside the board.`);
  return [x, y];
}

function rootStones(root: SgfNode, width: number, height: number): number[] {
  const setup = Array<number>(width * height).fill(0);
  const occupied = new Set<number>();
  for (const [key, color] of [["AE", 0], ["AB", 1], ["AW", 2]] as const) {
    for (const entry of root.properties.get(key) ?? []) {
      const corners = entry.split(":");
      if (corners.length > 2) throw new Error("Invalid SGF setup range.");
      const [firstX, firstY] = point(corners[0], width, height);
      const [lastX, lastY] = corners.length === 2 ? point(corners[1], width, height) : [firstX, firstY];
      if (lastX < firstX || lastY < firstY) throw new Error("An SGF setup range needs its upper left point first.");
      for (let y = firstY; y <= lastY; y++) for (let x = firstX; x <= lastX; x++) {
        const at = (height - 1 - y) * width + x;
        if (occupied.has(at)) throw new Error("Overlapping SGF setup stones.");
        occupied.add(at);
        setup[at] = color;
      }
    }
  }
  return setup;
}

function readResult(text: string | undefined): GameResult | undefined {
  if (!text || /^(?:void|\?)$/i.test(text)) return undefined;
  if (/^(?:0|draw|jigo)$/i.test(text)) return { kind: "recorded", winners: [], reason: "Recorded draw" };
  const match = /^([bw])\+([\s\S]*)$/i.exec(text);
  if (!match) throw new Error("Invalid SGF result.");
  const [, color, suffix] = match;
  const winners = [color.toUpperCase() === "B" ? 0 : 1];
  if (/^(?:r|resign)$/i.test(suffix)) return { kind: "resignation", winners, reason: "Recorded resignation" };
  if (/^(?:t|time)$/i.test(suffix)) return { kind: "timeout", winners, reason: "Recorded time forfeit" };
  if (/^(?:f|forfeit)$/i.test(suffix)) return { kind: "forfeit", winners, reason: "Recorded forfeit" };
  if (/^(?:\d+\.?\d*|\.\d+)$/.test(suffix)) {
    return { kind: "score", winners, margin: Number(suffix), reason: `Recorded win by ${suffix} points` };
  }
  return { kind: "recorded", winners, reason: "Recorded win" };
}

function boardSize(root: SgfNode): [number, number] {
  const size = single(root, "SZ") ?? "19";
  if (!/^\d+(?::\d+)?$/.test(size)) throw new Error("Invalid SGF board dimensions.");
  const [width, height = width] = size.split(":").map(Number);
  if (width < 1 || height < 1 || width > 52 || height > 52) throw new Error("SGF boards use 1 to 52 points per side.");
  return [width, height];
}

export function importSgf(source: string, fallbackTitle: string): SavedGame {
  const nodes = readSgfTree(source);
  const root = nodes[0];
  if ((single(root, "GM") ?? "1") !== "1") throw new Error("This SGF game is not Go.");
  const [width, height] = boardSize(root);
  const handicap = Number(single(root, "HA") ?? "0");
  const first = single(root, "PL") ?? (handicap >= 2 && root.properties.has("AB") ? "W" : "B");
  if (first !== "B" && first !== "W") throw new Error("Starting SGF color must be B or W.");
  const komi = Number(single(root, "KM") ?? "0");
  if (!Number.isFinite(komi)) throw new Error("Invalid SGF komi.");
  const rulesName = single(root, "RU") ?? "";
  const territory = /japanese|korean/i.test(rulesName);
  const suicide = /new zealand|tromp.taylor/i.test(rulesName);
  const base = { ...standardGoOptions(), board: goRectangle(width, height), cleg: { source: rectangleSource(width, height), seed: 0 } };
  const { config, game } = prepareGame({ game: "go", rules: {
    ...base, setup: rootStones(root, width, height), turns: first === "W" ? [...base.turns].reverse() : base.turns,
    komi: [Math.max(0, -komi), Math.max(0, komi)], scoreRule: territory ? "territory" : "area",
    koRule: territory || rulesName === "Boards simple ko" ? "simple" : /chinese|tromp.taylor/i.test(rulesName) ? "positional" : "situational",
    allowSuicide: suicide,
  } });
  const imported: number[] = [];
  for (const node of nodes) {
    const previous = node.parent === null ? 0 : imported[node.parent];
    const black = single(node, "B"), white = single(node, "W");
    if (black !== undefined && white !== undefined) throw new Error("An SGF node can record one move.");
    if (node !== root && ["AB", "AW", "AE", "PL"].some(key => node.properties.has(key))) {
      throw new Error("Import SGF setup stones and the starting color in the root node.");
    }
    const raw = black ?? white;
    if (raw === undefined) { imported.push(previous); continue; }
    const actor = black !== undefined ? 0 : 1;
    if (game.view(previous).actor !== actor) throw new Error(`Unexpected SGF turn at ply ${game.view(previous).ply + 1}.`);
    let move: Move;
    if (raw === "" || (raw === "tt" && width <= 19 && height <= 19)) {
      move = pass;
    } else {
      const [x, y] = point(raw, width, height);
      const at = (height - 1 - y) * width + x;
      move = placeStone(at, actor + 1);
    }
    imported.push(game.branch(previous, move, { reuseContinuation: false }));
  }
  let main = 0;
  let declared = single(root, "RE");
  while (nodes[main].children.length) {
    main = nodes[main].children[0];
    declared = single(nodes[main], "RE") ?? declared;
  }
  const result = readResult(declared);
  const head = result ? game.recordResult(imported[main], result) : imported[main];
  const players = [single(root, "PB"), single(root, "PW")].filter(Boolean);
  const title = (single(root, "GN")?.trim() || players.join(" vs ") || fallbackTitle).slice(0, 80);
  return { ...gameRecordHeader(game, config, title, head), tree: game.record() };
}
