import type { ProgramInfo } from "../../../ai/external.js";
import type { BoardGraph } from "../../../core/board.js";
import type { GoConfig } from "../config.js";
import type { GtpCapabilities } from "./capabilities.js";
import { gtpPositionIssue, inspectGtpGame } from "./compatibility.js";

export interface GtpEngineInfo extends ProgramInfo {
  readonly capabilities: GtpCapabilities;
}

export interface GtpSettings {
  readonly engineId: string;
  readonly modelId?: string;
  readonly visits?: number;
}

export interface GtpOptions {
  readonly engines: readonly (GtpEngineInfo & { readonly issue?: string })[];
  readonly issue?: string;
}

export const gtpVisitLimit = 512;

export function gtpOptions(rules: GoConfig, board: BoardGraph, engines: readonly GtpEngineInfo[]): GtpOptions {
  const { position, error } = inspectGtpGame(rules, board);
  return {
    issue: error,
    engines: engines.map(engine => ({ ...engine, issue: position && gtpPositionIssue(position, engine.capabilities) })),
  };
}

export function gtpSettingsIssue(engine: GtpEngineInfo, { modelId, visits }: GtpSettings) {
  if (engine.models) {
    if (!modelId || !engine.models.some(file => file.id === modelId)) return "Choose an available GTP model.";
  } else if (modelId !== undefined) return "This engine has no model selection.";
  if (engine.capabilities.visits) {
    if (visits === undefined) return "Choose a GTP visit budget.";
  } else if (visits !== undefined) return "This engine has no visit setting.";
}

export function gtpSelectionIssue(options: GtpOptions | undefined, selection: GtpSettings) {
  const entry = options?.engines.find(engine => engine.id === selection.engineId);
  if (!entry) return "The selected GTP engine is unavailable.";
  return options?.issue ?? entry.issue ?? gtpSettingsIssue(entry, selection);
}

export function readGtp(input: Record<string, unknown>, host: string, options?: GtpOptions) {
  if (host !== "server") throw new Error("GTP engines run on the server.");
  if (Object.keys(input).some(key => !["algorithm", "engineId", "modelId", "visits"].includes(key))) {
    throw new Error("Unknown GTP setting.");
  }
  const { engineId, modelId, visits } = input;
  if (typeof engineId !== "string" || !engineId) throw new Error("Choose a GTP engine.");
  if (modelId !== undefined && (typeof modelId !== "string" || !modelId)) throw new Error("Choose a GTP model.");
  if (visits !== undefined && (typeof visits !== "number" || !Number.isSafeInteger(visits) || visits < 1 || visits > gtpVisitLimit)) {
    throw new Error(`Choose a search budget of 1 to ${gtpVisitLimit} visits.`);
  }
  const settings = {
    algorithm: "gtp", engineId, ...(modelId !== undefined && { modelId }), ...(visits !== undefined && { visits }),
  } as const;
  const issue = options && gtpSelectionIssue(options, settings);
  if (issue) throw new Error(issue);
  return settings;
}
