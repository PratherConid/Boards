import type { Estimates } from "../../../ai/protocol.js";
import { rootFields, type GtpField } from "./capabilities.js";

type GtpEstimates = Pick<Estimates, typeof rootFields[number]>;

interface GtpCandidate extends GtpEstimates {
  readonly point: string;
  readonly prior?: number;
  readonly pv?: readonly string[];
}

/** The worker translates coordinates using its own verified board. No engine
 * text, other than coordinates, crosses the process boundary. */
export interface GtpEvaluation extends GtpEstimates {
  readonly candidates: readonly GtpCandidate[];
  readonly ownership?: readonly number[];
}

export interface GtpResult {
  readonly move?: string;
  readonly evaluation?: GtpEvaluation;
}

function number(token: string, min = -Infinity, max = Infinity) {
  const value = Number(token);
  if (!Number.isFinite(value) || value < min || value > max) throw new Error("Invalid GTP analysis value.");
  return value;
}

function count(token: string) {
  const value = number(token, 0);
  if (!Number.isSafeInteger(value)) throw new Error("Invalid GTP visit count.");
  return value;
}

function estimates(tokens: string[], fields: readonly GtpField[]) {
  const stats: { -readonly [K in keyof GtpEstimates]: number } = {};
  for (const key of rootFields) {
    const index = tokens.indexOf(key);
    if (index < 0 || !fields.includes(key)) continue;
    const value = tokens[index + 1];
    stats[key] = key === "visits" ? count(value) : key === "winrate" ? number(value, 0, 1)
      : key === "scoreStdev" ? number(value, 0) : number(value);
  }
  return stats;
}

const coordinate = /^(?:pass|[A-HJ-Z]+[1-9]\d*)$/i;

function candidate(tokens: string[], fields: readonly GtpField[]) {
  const move = tokens.indexOf("move");
  const point = tokens[move + 1];
  if (move < 0 || !coordinate.test(point)) throw new Error("Invalid GTP candidate.");
  const prior = tokens.indexOf("prior");
  const start = tokens.indexOf("pv");
  const pv: string[] = [];
  if (start >= 0 && fields.includes("pv")) {
    for (const token of tokens.slice(start + 1)) {
      if (!coordinate.test(token)) break;
      pv.push(token);
    }
  }
  return {
    point, ...estimates(tokens, fields),
    ...(prior >= 0 && fields.includes("prior") ? { prior: number(tokens[prior + 1], 0, 1) } : {}),
    ...(pv.length ? { pv } : {}),
  };
}

/** Each info line replaces the previous snapshot. Symmetry aliases can repeat
 * visits, so only rootInfo measures the total work spent on this position. */
export function kataSnapshot(line: string, fields: readonly GtpField[], area: number) {
  const parts = line.trim().split(/(?:^|\s+)(info|rootInfo|ownership)(?=\s|$)/);
  const candidates: GtpCandidate[] = [];
  let root: string[] = [];
  let ownership: number[] | undefined;
  for (let i = 1; i < parts.length; i += 2) {
    const tokens = parts[i + 1].trim().split(/\s+/);
    switch (parts[i]) {
      case "info": candidates.push(candidate(tokens, fields)); break;
      case "rootInfo": root = tokens; break;
      case "ownership":
        if (!fields.includes("ownership")) break;
        if (tokens.length !== area) throw new Error("GTP ownership dimensions do not match the board.");
        ownership = tokens.map(value => number(value, -1, 1));
    }
  }
  const visits = root.indexOf("visits");
  return {
    // A streaming search needs the count even if the UI doesn't request it.
    total: visits < 0 ? undefined : count(root[visits + 1]),
    evaluation: { ...estimates(root, fields), candidates, ...(ownership ? { ownership } : {}) } satisfies GtpEvaluation,
  };
}
