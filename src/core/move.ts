import type { ActionView, MoveChoice } from "./views.generated.js";
import type { Id64 } from "./id.js";
import type { VertexId } from "./board.js";

export type { ActionView, MoveChoice };

export type VertexSelection = { readonly kind: "vertex"; readonly id: VertexId };
export type VertexList<Ids extends readonly VertexId[] = readonly VertexId[]> = { readonly kind: "vertices"; readonly ids: Ids };
export type OptionSelection<Id extends string = string> = { readonly kind: "option"; readonly id: Id };
export type Selection = VertexSelection | VertexList | OptionSelection;

export type MoveFields = Readonly<Record<string, Selection>>;

export interface Move<Fields extends MoveFields = MoveFields> {
  readonly fields: Readonly<Fields>;
}

export type ActionId = Id64;
export type ActionIndex = number;
export const actionVersion = 1;

export interface MoveInput {
  inspect(prefix: readonly ActionId[]): ActionView;
  decode(actions: readonly ActionId[]): MoveChoice;
  validate(move: Move): MoveChoice;
}

export const pass: Move<Record<string, never>> = { fields: {} };
export const vertex = (id: VertexId): VertexSelection => ({ kind: "vertex", id });
export const vertices = <const Ids extends readonly VertexId[]>(...ids: Ids): VertexList<Ids> => ({ kind: "vertices", ids });
export const option = <Id extends string>(id: Id): OptionSelection<Id> => ({ kind: "option", id });

export function inactiveActions(finish: ActionIndex): ActionView {
  return { vertices: [], options: [], finish, finishKind: null };
}

/** Return the human player's action sequence, or undefined to keep the draft open. */
export function completeSelection(
  draft: readonly ActionIndex[], actions: ActionView, intent: "play" | "finish" | "pass",
): ActionIndex[] | undefined {
  if (intent === "play" && (actions.finishKind !== "move" || actions.vertices.length || actions.options.length)) return;
  if (intent === "pass" && actions.finishKind !== "pass") throw new Error("Passing is unavailable.");
  if (actions.finishKind === null) throw new Error("Complete the move before submitting.");
  return [...draft, actions.finish];
}

export function finishLabel({ finishKind }: ActionView): string | null {
  if (finishKind === null) return null;
  return finishKind === "pass" ? "Pass" : "Finish";
}
