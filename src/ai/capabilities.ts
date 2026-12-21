import type { ProgramSelection } from "./external.js";
import type { SearchOperation } from "./protocol.js";
import type { AlgorithmId, AlgorithmOptions, Selection } from "./types.js";

export type Preview = "analysis" | "sample" | "suggestion";
/** Discovery owns the choice of evaluator, engine and model. */
export type AlgorithmSetting<Id extends AlgorithmId = AlgorithmId> = {
  [K in Id]: Exclude<keyof AlgorithmOptions[K], keyof Selection | keyof ProgramSelection>;
}[Id];
export type CommandSetting = "visits" | "temperature";

/** Evaluate from the selection even when a numeric input is still incomplete. */
export interface AlgorithmCapabilities {
  readonly settings: Readonly<Partial<Record<AlgorithmSetting, boolean>>>;
  readonly preview: Preview;
  readonly draftIssue?: (prefix: readonly number[]) => string | undefined;
  readonly continuous: boolean;
}

export function requireSetting({ settings }: AlgorithmCapabilities, key: CommandSetting) {
  if (!settings[key]) throw new Error(`This algorithm does not use ${key}.`);
}

/** A whole-turn protocol cannot constrain a move to a selection prefix. */
export function wholeMoveIssue(prefix: readonly number[]) {
  if (prefix.length) return "Finish or cancel the current selection first.";
}

/** Match permissions, turn ownership and busy state are checked by the host. */
export function operationIssue(capabilities: Pick<AlgorithmCapabilities, "continuous" | "draftIssue">,
  operation: SearchOperation, prefix: readonly number[]) {
  const issue = capabilities.draftIssue?.(prefix);
  if (issue) return issue;
  if (operation === "continuous" && !capabilities.continuous) return "Live analysis is unavailable for this selection.";
}
