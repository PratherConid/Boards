import type { ProgramInfo } from "../../../ai/external.js";
import type { BoardGraph } from "../../../core/board.js";
import type { GoConfig } from "../config.js";
import type { GtpCapabilities } from "./capabilities.js";
import { gtpPositionIssue, inspectGtpGame, type GtpPosition } from "./compatibility.js";

export interface GtpEngineInfo extends ProgramInfo {
  readonly capabilities: GtpCapabilities;
}

export interface GtpSettings {
  readonly engineId: string;
  readonly modelId?: string;
  readonly visits?: number;
  readonly gnuGoLevel?: number;
  readonly gnuGoMonteCarlo?: boolean;
  readonly gnuGoMcGamesPerLevel?: number;
}

export interface GtpOptions {
  readonly engines: readonly GtpEngineInfo[];
  readonly position?: GtpPosition;
  readonly issue?: string;
}

export const gtpVisitLimit = 512;
export const gnuGoLevelRange = { min: 0, max: 10, default: 10 } as const;
// GNU Go allocates its search tree up front. Bound a server request to
// at most one million simulations at the highest supported level.
export const gnuGoMcGamesPerLevelRange = { min: 1, max: 100_000, default: 8_000 } as const;

export function gtpOptions(rules: GoConfig, board: BoardGraph, engines: readonly GtpEngineInfo[]): GtpOptions {
  const { position, error } = inspectGtpGame(rules, board);
  return { engines, position, issue: error };
}

export function describeGtp(settings: GtpSettings, engine?: GtpEngineInfo) {
  const parts = [engine?.name ?? settings.engineId];
  if (settings.modelId) {
    const model = engine?.models?.find(m => m.id === settings.modelId);
    parts[0] += " / " + (model ? model.name + " · " : "") + settings.modelId.slice(0, 8);
  }
  if (settings.visits !== undefined) parts.push(`${settings.visits} visits`);
  if (settings.gnuGoLevel !== undefined) parts.push(`Level ${settings.gnuGoLevel}`);
  if (settings.gnuGoMonteCarlo) {
    parts.push("Monte Carlo");
    if (settings.gnuGoMcGamesPerLevel !== undefined) parts.push(`${settings.gnuGoMcGamesPerLevel} games per level`);
  }
  return parts.join(" · ");
}

export function gtpSettingsIssue(engine: GtpEngineInfo, settings: GtpSettings) {
  const { modelId, visits, gnuGoLevel, gnuGoMonteCarlo, gnuGoMcGamesPerLevel } = settings;
  const { capabilities } = engine;
  if (engine.models) {
    if (!modelId || !engine.models.some(file => file.id === modelId)) return "Choose an available GTP model.";
  } else if (modelId !== undefined) return "This engine has no model selection.";
  if (capabilities.visits) {
    if (visits === undefined) return "Choose a GTP visit budget.";
  } else if (visits !== undefined) return "This engine has no visit setting.";
  if (gnuGoLevel !== undefined && !capabilities.gnuGoLevel) return "This engine has no level setting.";
  if (gnuGoMonteCarlo !== undefined && !capabilities.gnuGoMonteCarlo) return "This engine has no Monte Carlo setting.";
  if (gnuGoMcGamesPerLevel !== undefined) {
    if (!capabilities.gnuGoMcGamesPerLevel) return "This engine has no Monte Carlo games per level setting.";
    if (!gnuGoMonteCarlo) return "Enable Monte Carlo before setting games per level.";
  }
}

export function gtpSelectionIssue(options: GtpOptions | undefined, selection: GtpSettings) {
  const entry = options?.engines.find(engine => engine.id === selection.engineId);
  if (!entry) return "The selected GTP engine is unavailable.";
  return options?.issue ?? gtpSettingsIssue(entry, selection)
    ?? (options?.position && gtpPositionIssue(options.position, entry.capabilities, selection.gnuGoMonteCarlo));
}

function integer(value: unknown, label: string, { min, max }: { min: number; max: number }) {
  if (value === undefined) return;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < min || value > max) {
    throw new Error(`Choose ${label} from ${min} to ${max}.`);
  }
  return value;
}

export function readGtp(input: Record<string, unknown>, host: string, options?: GtpOptions) {
  if (host !== "server") throw new Error("GTP engines run on the server.");
  const keys = ["algorithm", "engineId", "modelId", "visits", "gnuGoLevel", "gnuGoMonteCarlo", "gnuGoMcGamesPerLevel"];
  if (Object.keys(input).some(key => !keys.includes(key))) throw new Error("Unknown GTP setting.");
  const { engineId, modelId, gnuGoMonteCarlo } = input;
  if (typeof engineId !== "string" || !engineId) throw new Error("Choose a GTP engine.");
  if (modelId !== undefined && (typeof modelId !== "string" || !modelId)) throw new Error("Choose a GTP model.");
  if (gnuGoMonteCarlo !== undefined && typeof gnuGoMonteCarlo !== "boolean") throw new Error("Monte Carlo must be on or off.");
  const visits = integer(input.visits, "a visit budget", { min: 1, max: gtpVisitLimit });
  const gnuGoLevel = integer(input.gnuGoLevel, "a level", gnuGoLevelRange);
  const gnuGoMcGamesPerLevel = integer(input.gnuGoMcGamesPerLevel, "Monte Carlo games per level", gnuGoMcGamesPerLevelRange);
  const settings = {
    algorithm: "gtp", engineId,
    ...(modelId !== undefined && { modelId }), ...(visits !== undefined && { visits }),
    ...(gnuGoLevel !== undefined && { gnuGoLevel }), ...(gnuGoMonteCarlo !== undefined && { gnuGoMonteCarlo }),
    ...(gnuGoMcGamesPerLevel !== undefined && { gnuGoMcGamesPerLevel }),
  } as const;
  const issue = options && gtpSelectionIssue(options, settings);
  if (issue) throw new Error(issue);
  return settings;
}
