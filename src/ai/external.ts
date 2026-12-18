import type { GtpEvaluation, GtpResult } from "../games/go/gtp/analysis.js";
import type { GtpEngineInfo } from "../games/go/gtp/settings.js";
import type { GtpTurn } from "../games/go/gtp/turn.js";

/** An absent model list means the program needs no model selection. An
 * empty one means a model is required but none was found. */
export interface ProgramInfo {
  readonly id: string;
  readonly name: string;
  readonly models?: readonly { readonly id: string; readonly name: string }[];
}

/** Each protocol owns its public description and the private messages
 * exchanged between the replay worker and the server. */
export interface ExternalAlgorithms {
  gtp: { info: GtpEngineInfo; turn: GtpTurn; update: GtpEvaluation; result: GtpResult };
}

export type ExternalId = keyof ExternalAlgorithms;
export type ExternalTurn<Id extends ExternalId = ExternalId> = ExternalAlgorithms[Id]["turn"];
export type ExternalUpdate<Id extends ExternalId = ExternalId> = ExternalAlgorithms[Id]["update"];
export type ExternalResult<Id extends ExternalId = ExternalId> = ExternalAlgorithms[Id]["result"];
export type ExternalRunner<Id extends ExternalId> =
  (turn: ExternalTurn<Id>, progress: (update: ExternalUpdate<Id>) => void) => Promise<ExternalResult<Id>>;
export type ExternalEngines = {
  readonly [Id in ExternalId]?: readonly ExternalAlgorithms[Id]["info"][];
};
