import type { GtpCapabilities } from "./capabilities.js";

/** Only public descriptors and recognized capabilities reach the browser. */
export interface GtpEngineInfo {
  readonly id: string;
  readonly name: string;
  readonly type: "katago";
  readonly capabilities: GtpCapabilities;
  readonly models: readonly { readonly id: string; readonly name: string }[];
}

export interface GtpSettings {
  readonly engineId: string;
  readonly modelId: string;
  readonly visits: number;
}

export interface GtpOptions {
  readonly engines: readonly GtpEngineInfo[];
  readonly issue?: string;
}

export const gtpVisitLimit = 512;

export function hasGtpModel(options: GtpOptions | undefined, selection: GtpSettings) {
  return options && !options.issue && options.engines.some(engine =>
    engine.id === selection.engineId && engine.models.some(model => model.id === selection.modelId));
}

export function readGtp(input: Record<string, unknown>, host: string, options?: GtpOptions) {
  if (host !== "server") throw new Error("GTP engines run on the server.");
  if (Object.keys(input).some(key => !["algorithm", "engineId", "modelId", "visits"].includes(key))) {
    throw new Error("Unknown GTP setting.");
  }
  const { engineId, modelId, visits } = input;
  if (typeof engineId !== "string" || !engineId || typeof modelId !== "string" || !modelId) {
    throw new Error("Choose a GTP engine and model.");
  }
  if (typeof visits !== "number" || !Number.isSafeInteger(visits) || visits < 1 || visits > gtpVisitLimit) {
    throw new Error(`Choose a search budget of 1 to ${gtpVisitLimit} visits.`);
  }
  const settings = { algorithm: "gtp", engineId, modelId, visits } as const;
  if (options && !hasGtpModel(options, settings)) throw new Error(options.issue ?? "The GTP engine or model is unavailable.");
  return settings;
}
