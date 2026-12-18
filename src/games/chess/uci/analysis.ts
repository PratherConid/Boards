import type { Estimates, SearchScore } from "../../../ai/protocol.js";
import type { UciField } from "./capabilities.js";
import { uciMovePattern } from "./moves.js";

type UciEstimates = Pick<Estimates, Exclude<UciField, "pv">>;

interface Line extends UciEstimates {
  readonly pv?: readonly string[];
}

export interface UciEvaluation extends UciEstimates {
  readonly lines: readonly Line[];
}

export interface UciResult {
  readonly move: string;
  readonly evaluation?: UciEvaluation;
}

function number(text: string, signed = false) {
  const n = Number(text);
  if (!/^[+-]?\d+$/.test(text) || !Number.isSafeInteger(n) || (!signed && n < 0)) {
    throw new Error("Invalid numeric value in UCI analysis.");
  }
  return n;
}

function readScore(tokens: string[], at: number): SearchScore {
  const [unit, value, qualifier] = tokens.slice(at + 1, at + 4);
  if (unit !== "cp" && unit !== "mate") throw new Error("Invalid UCI score unit.");
  const bound = qualifier === "lowerbound" ? "lower" : qualifier === "upperbound" ? "upper" : undefined;
  return { unit: unit === "cp" ? "centipawns" : "mate", value: number(value, true), ...(bound && { bound }) };
}

/** UCI info lines are incremental. A new principal variation replaces its
 * rank, while progress-only messages may update the total node count. */
export class UciAnalysis {
  private readonly ranks = new Map<number, Line>();
  private nodes?: number;

  constructor(private readonly fields: readonly UciField[], private readonly count: number) {}

  accept(text: string) {
    if (!this.fields.length || !/^info\s/.test(text)) return false;
    const tokens = text.split(/\s+/);
    // A free-form diagnostic may contain words like "score" or "pv".
    // The PV itself can precede other typed fields.
    const start = tokens.findIndex(key => ["string", "refutation", "currline"].includes(key));
    const header = start < 0 ? tokens : tokens.slice(0, start);
    const read = (key: string) => {
      const at = header.indexOf(key);
      return at >= 0 ? number(header[at + 1]) : undefined;
    };
    const rank = read("multipv") ?? 1;
    if (rank < 1 || rank > this.count) return false;
    const nodes = this.fields.includes("nodes") ? read("nodes") : undefined;
    const changedNodes = nodes !== undefined && nodes !== this.nodes;
    if (changedNodes) this.nodes = nodes;
    const scoreAt = header.indexOf("score");
    const pvAt = this.fields.includes("pv") ? header.indexOf("pv") : -1;
    let pv: string[] | undefined;
    if (pvAt >= 0 && pvAt + 1 < header.length) {
      let end = pvAt + 1;
      while (end < header.length && uciMovePattern.test(header[end])) end++;
      if (end === pvAt + 1) throw new Error("Invalid UCI variation.");
      pv = header.slice(pvAt + 1, end);
    }
    const depth = this.fields.includes("depth") ? read("depth") : undefined;
    const score = this.fields.includes("score") && scoreAt >= 0 ? readScore(header, scoreAt) : undefined;
    const previous = this.ranks.get(rank);
    // A currmove line at a greater depth is not a new scored variation.
    if (!score && !pv && (depth === undefined || previous?.pv || previous?.score)) return changedNodes;
    if (previous?.depth !== undefined && depth !== undefined && previous.depth > depth) return changedNodes;
    const same = previous && (!pv || !previous.pv || previous.pv[0] === pv[0])
      && (depth === undefined || previous.depth === depth);
    this.ranks.set(rank, {
      ...(same && previous), ...(depth !== undefined && { depth }), ...(score && { score }), ...(pv && { pv }),
    });
    return true;
  }

  snapshot(): UciEvaluation | undefined {
    const first = this.ranks.get(1);
    if (!first && this.nodes === undefined) return;
    const { score, depth } = first ?? {};
    // An unfinished iteration can report the same move at two ranks.
    const seen = new Set<string>();
    const lines: Line[] = [];
    for (const rank of [...this.ranks.keys()].sort((a, b) => a - b)) {
      const line = this.ranks.get(rank)!;
      const move = line.pv?.[0];
      if (move && !seen.has(move)) {
        seen.add(move);
        lines.push(line);
      }
    }
    return {
      ...(depth !== undefined && { depth }), ...(score && { score }),
      ...(this.nodes !== undefined && { nodes: this.nodes }), lines,
    };
  }
}
