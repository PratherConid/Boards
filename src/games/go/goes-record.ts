import type { RecordedNode } from "../../core/game-tree.js";
import { option, pass, vertex } from "../../core/move.js";
import { gameRecordHeader, prepareGame, type SavedGame } from "../catalog.js";
import { importGoesPreset, type GoesPreset } from "./goes-import.js";

interface GoesRecord {
  readonly config: GoesPreset & { readonly boardSeed?: number | null };
  readonly moves: readonly { readonly pos: number | null; readonly stone?: number | null }[];
  readonly resigns?: readonly (readonly [number, readonly number[]])[];
}

function dictionary(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

export function goesData(value: unknown): { preset: GoesPreset; seed: number | null; record?: GoesRecord } | undefined {
  const raw = dictionary(value);
  const record = dictionary(raw?.finishedGame) ?? raw;
  const config = dictionary(record?.config);
  if (typeof config?.boardDescr === "string" && Array.isArray(record?.moves)) {
    return {
      preset: config as unknown as GoesPreset,
      seed: readSeed(config.boardSeed),
      record: record as unknown as GoesRecord,
    };
  }
  if (typeof raw?.boardDescr === "string") {
    return { preset: raw as unknown as GoesPreset, seed: readSeed(raw.boardSeed) };
  }
  return undefined;
}

function readSeed(value: unknown): number | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value >= 2 ** 32) {
    throw new Error("A Goes board seed must be an unsigned 32-bit integer.");
  }
  return value;
}

export function convertGoes(value: unknown, title: string): SavedGame {
  const source = goesData(value);
  if (!source) throw new Error("Expected a Goes game preset or finished game.");
  const rules = importGoesPreset(source.preset, source.seed ?? (source.record ? null : 0));
  const entries: RecordedNode[] = [];
  const record = source.record;
  if (record) {
    const resignations = new Map<number, readonly number[]>(record.resigns);
    const resigned = new Set<number>();
    for (const ply of resignations.keys()) {
      if (!Number.isSafeInteger(ply) || ply < 0 || ply > record.moves.length) throw new Error("Invalid Goes resignation index.");
    }
    for (let ply = 0; ply <= record.moves.length; ply++) {
      for (const seatNumber of resignations.get(ply) ?? []) {
        const actor = seatNumber - 1;
        if (!Number.isInteger(actor) || actor < 0 || actor >= rules.seats.length || resigned.has(actor)) {
          throw new Error("Invalid or duplicate Goes resignation.");
        }
        resigned.add(actor);
        entries.push({ parent: entries.length, event: { kind: "resign", actor } });
      }
      if (ply === record.moves.length) break;
      const input = record.moves[ply];
      if (!input || (input.pos !== null && !Number.isSafeInteger(input.pos))) throw new Error(`Invalid Goes move ${ply + 1}.`);
      const turn = rules.turns[ply % rules.turns.length];
      const stone = input.stone ?? (turn.stones.length === 1 ? turn.stones[0] : undefined);
      if (input.pos !== null && stone === undefined) throw new Error(`Goes move ${ply + 1} has no stone color.`);
      const move = input.pos === null ? pass : { fields: { at: vertex(input.pos), stone: option(`stone-${stone}`) } };
      entries.push({
        parent: entries.length,
        event: { kind: "move", actor: turn.player, move, ...(resigned.has(turn.player) && { automatic: true }) },
      });
    }
  }
  const { config, game } = prepareGame({ game: "go", rules });
  return { ...gameRecordHeader(game, config, title, entries.length), tree: { nodes: entries } };
}
