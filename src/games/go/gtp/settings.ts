import {
  programIssue, programLabel, readProgramSelection, type ProgramInfo, type ProgramSelection,
} from "../../../ai/external.js";
import type { GtpCapabilities } from "./capabilities.js";
import { gtpPositionIssue, type GtpPosition } from "./compatibility.js";

export interface GtpEngineInfo extends ProgramInfo {
  readonly capabilities: GtpCapabilities;
}

export interface GtpSettings extends ProgramSelection {
  readonly visits?: number;
  readonly gnuGoLevel?: number;
  readonly gnuGoMonteCarlo?: boolean;
  readonly gnuGoMcGamesPerLevel?: number;
}

export const gtpVisitLimit = 512;
export const gnuGoLevelRange = { min: 0, max: 10, default: 10 } as const;
// GNU Go allocates its search tree up front. Bound a server request to
// at most one million simulations at the highest supported level.
export const gnuGoMcGamesPerLevelRange = { min: 1, max: 100_000, default: 8_000 } as const;

export function activeGtpSettings(engine?: GtpEngineInfo, settings?: GtpSettings) {
  const caps = engine?.capabilities;
  const gnuGoMonteCarlo = !!caps?.gnuGoMonteCarlo;
  return {
    visits: !!caps?.visits,
    gnuGoLevel: !!caps?.gnuGoLevel,
    gnuGoMonteCarlo,
    gnuGoMcGamesPerLevel: gnuGoMonteCarlo && !!settings?.gnuGoMonteCarlo && !!caps?.gnuGoMcGamesPerLevel,
  };
}

export function describeGtp(settings: GtpSettings, engine?: GtpEngineInfo) {
  const parts = [programLabel(settings, engine)];
  if (settings.visits !== undefined) parts.push(`${settings.visits} visits`);
  if (settings.gnuGoLevel !== undefined) parts.push(`Level ${settings.gnuGoLevel}`);
  if (settings.gnuGoMonteCarlo) {
    parts.push("Monte Carlo");
    if (settings.gnuGoMcGamesPerLevel !== undefined) parts.push(`${settings.gnuGoMcGamesPerLevel} games per level`);
  }
  return parts.join(" · ");
}

export function gtpSettingsIssue(engine: GtpEngineInfo, settings: GtpSettings, position?: GtpPosition) {
  const issue = programIssue(engine, settings);
  if (issue) return issue;
  const { visits, gnuGoLevel, gnuGoMonteCarlo, gnuGoMcGamesPerLevel } = settings;
  const active = activeGtpSettings(engine, settings);
  if (active.visits) {
    if (visits === undefined) return "Choose a GTP visit budget.";
  } else if (visits !== undefined) return "This engine has no visit setting.";
  if (gnuGoLevel !== undefined && !active.gnuGoLevel) return "This engine has no level setting.";
  if (gnuGoMonteCarlo !== undefined && !active.gnuGoMonteCarlo) return "This engine has no Monte Carlo setting.";
  if (gnuGoMcGamesPerLevel !== undefined && !active.gnuGoMcGamesPerLevel) {
    return "Monte Carlo games per level requires an engine with that setting and Monte Carlo enabled.";
  }
  return position && gtpPositionIssue(position, engine.capabilities, gnuGoMonteCarlo);
}

function integer(value: unknown, label: string, { min, max }: { min: number; max: number }) {
  if (value === undefined) return;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < min || value > max) {
    throw new Error(`Choose ${label} from ${min} to ${max}.`);
  }
  return value;
}

export function readGtp(input: Record<string, unknown>) {
  const keys = ["algorithm", "engineId", "modelId", "visits", "gnuGoLevel", "gnuGoMonteCarlo", "gnuGoMcGamesPerLevel"];
  if (Object.keys(input).some(key => !keys.includes(key))) throw new Error("Unknown GTP setting.");
  const { gnuGoMonteCarlo } = input;
  if (gnuGoMonteCarlo !== undefined && typeof gnuGoMonteCarlo !== "boolean") throw new Error("Monte Carlo must be on or off.");
  const visits = integer(input.visits, "a visit budget", { min: 1, max: gtpVisitLimit });
  const gnuGoLevel = integer(input.gnuGoLevel, "a level", gnuGoLevelRange);
  const gnuGoMcGamesPerLevel = integer(input.gnuGoMcGamesPerLevel, "Monte Carlo games per level", gnuGoMcGamesPerLevelRange);
  return {
    algorithm: "gtp", ...readProgramSelection(input),
    ...(visits !== undefined && { visits }),
    ...(gnuGoLevel !== undefined && { gnuGoLevel }), ...(gnuGoMonteCarlo !== undefined && { gnuGoMonteCarlo }),
    ...(gnuGoMcGamesPerLevel !== undefined && { gnuGoMcGamesPerLevel }),
  } as const;
}
