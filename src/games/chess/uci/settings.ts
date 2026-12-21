import {
  programIssue, programLabel, readProgramSelection, type ProgramInfo, type ProgramSelection,
} from "../../../ai/external.js";
import { uciOptions, type Spin, type UciCapabilities } from "./capabilities.js";
import { uciPositionIssue, type UciPosition } from "./position.js";

export interface UciEngineInfo extends ProgramInfo {
  readonly capabilities: UciCapabilities;
}

export const uciLimits = {
  movetime: { label: "Time (ms)", min: 1, max: 60_000, default: 1_000 },
  depth: { label: "Depth (plies)", min: 1, max: 128, default: 12 },
  nodes: { label: "Nodes", min: 1, max: 2_147_483_647, default: 50_000 },
} as const;

export interface UciSettings extends ProgramSelection {
  readonly limit: keyof typeof uciLimits;
  readonly budget: number;
  readonly skillLevel?: number;
  readonly multiPv?: number;
}

export function activeUciSettings(engine?: UciEngineInfo) {
  const caps = engine?.capabilities;
  return { limit: true, budget: true, skillLevel: !!caps?.skillLevel, multiPv: !!caps?.multiPv };
}

export function describeUci(settings: UciSettings, engine?: UciEngineInfo) {
  const { limit, budget, skillLevel, multiPv } = settings;
  const parts = [programLabel(settings, engine), limit === "movetime" ? `${budget} ms`
    : limit === "depth" ? `Depth ${budget}` : `${budget} nodes`];
  if (skillLevel !== undefined) parts.push(`Skill ${skillLevel}`);
  if (multiPv !== undefined && multiPv > 1) parts.push(`${multiPv} lines`);
  return parts.join(" · ");
}

function optionIssue(name: string, value: number | undefined, range?: Spin) {
  if (value === undefined) return;
  if (!range) return `This engine has no ${name} setting.`;
  if (!Number.isSafeInteger(value) || value < range.min || value > range.max) {
    return `Choose ${name} from ${range.min} to ${range.max}.`;
  }
}

function isLimit(value: unknown): value is UciSettings["limit"] {
  return typeof value === "string" && Object.hasOwn(uciLimits, value);
}

function limitIssue({ limit, budget }: Pick<UciSettings, "limit" | "budget">) {
  if (!isLimit(limit)) return "Unknown UCI search limit.";
  const range = uciLimits[limit];
  if (budget === undefined) return "Choose a UCI search budget.";
  return optionIssue(range.label, budget, range);
}

export function uciSettingsIssue(engine: UciEngineInfo, settings: UciSettings, position?: UciPosition) {
  const caps = engine.capabilities;
  return programIssue(engine, settings)
    ?? (position && uciPositionIssue(position, caps))
    ?? limitIssue(settings)
    ?? optionIssue(uciOptions.skillLevel, settings.skillLevel, caps.skillLevel)
    ?? optionIssue(uciOptions.multiPv, settings.multiPv, caps.multiPv);
}

function integer(value: unknown, name: string) {
  if (typeof value !== "number" || !Number.isSafeInteger(value)) throw new Error(`Choose a whole number for ${name}.`);
  return value;
}

export function readUci(input: Record<string, unknown>) {
  const keys = ["algorithm", "engineId", "modelId", "limit", "budget", "skillLevel", "multiPv"];
  if (Object.keys(input).some(key => !keys.includes(key))) throw new Error("Unknown UCI setting.");
  const { limit = "movetime", skillLevel, multiPv } = input;
  if (!isLimit(limit)) throw new Error("Unknown UCI search limit.");
  const range = uciLimits[limit];
  const budget = input.budget === undefined ? range.default : integer(input.budget, range.label);
  const issue = limitIssue({ limit, budget });
  if (issue) throw new Error(issue);
  return {
    algorithm: "uci", ...readProgramSelection(input), limit, budget,
    ...(skillLevel !== undefined && { skillLevel: integer(skillLevel, uciOptions.skillLevel) }),
    ...(multiPv !== undefined && { multiPv: integer(multiPv, uciOptions.multiPv) }),
  } as const;
}
