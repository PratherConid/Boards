import type { BoardGraph } from "../core/board.js";
import type { GameMetadata } from "../core/views.generated.js";
import type { MoveInput } from "../core/move.js";
import type { RuleEvent } from "../core/rules.js";
import type { GameDefinition } from "../games/definition.js";
import type { UciEvaluation, UciResult } from "../games/chess/uci/analysis.js";
import type { UciPosition } from "../games/chess/uci/position.js";
import type { UciEngineInfo, UciSettings } from "../games/chess/uci/settings.js";
import type { UciTurn } from "../games/chess/uci/turn.js";
import type { GtpEvaluation, GtpResult } from "../games/go/gtp/analysis.js";
import type { GtpPosition } from "../games/go/gtp/compatibility.js";
import type { GtpEngineInfo, GtpSettings } from "../games/go/gtp/settings.js";
import type { GtpTurn } from "../games/go/gtp/turn.js";

/** External protocols see only the verified line and input at its tip. */
export interface ExternalPosition {
  readonly board: BoardGraph;
  readonly metadata: GameMetadata;
  readonly config: GameDefinition;
  readonly line: readonly RuleEvent[];
  readonly input: MoveInput;
}

/** An absent model list means the program needs no model selection. An
 * empty one means a model is required but none was found. */
export interface ProgramInfo {
  readonly id: string;
  readonly name: string;
  readonly models?: readonly { readonly id: string; readonly name: string }[];
}

export interface ProgramSelection {
  readonly engineId: string;
  readonly modelId?: string;
}

export function readProgramSelection({ engineId, modelId }: Record<string, unknown>): ProgramSelection {
  if (typeof engineId !== "string" || !engineId) throw new Error("Choose an engine.");
  if (modelId !== undefined && (typeof modelId !== "string" || !modelId)) throw new Error("Choose a model.");
  return { engineId, ...(modelId !== undefined && { modelId }) };
}

export function programIssue(engine: ProgramInfo, { modelId }: ProgramSelection) {
  if (engine.models) {
    if (!engine.models.some(file => file.id === modelId)) return "Choose an available engine model.";
  } else if (modelId !== undefined) return "This engine has no model selection.";
}

export function programLabel({ engineId, modelId }: ProgramSelection, engine?: ProgramInfo) {
  const name = engine?.name ?? engineId;
  if (!modelId) return name;
  const model = engine?.models?.find(m => m.id === modelId);
  return name + " / " + (model ? model.name + " · " : "") + modelId.slice(0, 8);
}

/** Each protocol owns its public description and the private messages
 * exchanged between the replay worker and the server. */
export interface ExternalAlgorithms {
  gtp: {
    info: GtpEngineInfo; settings: GtpSettings; position: GtpPosition;
    turn: GtpTurn; update: GtpEvaluation; result: GtpResult;
  };
  uci: {
    info: UciEngineInfo; settings: UciSettings; position: UciPosition;
    turn: UciTurn; update: UciEvaluation; result: UciResult;
  };
}

export type ExternalId = keyof ExternalAlgorithms;
export type Compatibility<Id extends ExternalId> =
  | { readonly position: ExternalAlgorithms[Id]["position"]; readonly issue?: never }
  | { readonly issue: string; readonly position?: never };
export type ProtocolOptions<Id extends ExternalId> = Compatibility<Id> & {
  readonly engines: readonly ExternalAlgorithms[Id]["info"][];
};
export type ExternalOptions = { readonly [Id in ExternalId]?: ProtocolOptions<Id> };
export type ExternalSettings = { [Id in ExternalId]: ExternalAlgorithms[Id]["settings"] };
export type ExternalTurn<Id extends ExternalId = ExternalId> = ExternalAlgorithms[Id]["turn"];
export type ExternalUpdate<Id extends ExternalId = ExternalId> = ExternalAlgorithms[Id]["update"];
export type ExternalResult<Id extends ExternalId = ExternalId> = ExternalAlgorithms[Id]["result"];
export type ExternalRunner<Id extends ExternalId> =
  (turn: ExternalTurn<Id>, progress: (update: ExternalUpdate<Id>) => void) => Promise<ExternalResult<Id>>;
export type ExternalEngines = {
  readonly [Id in ExternalId]?: readonly ExternalAlgorithms[Id]["info"][];
};
