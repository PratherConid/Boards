import type { Id64 } from "./id.js";
import type { VertexId, VertexIndex } from "./board.js";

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

export interface MoveOption {
  readonly id: string;
  readonly label: string;
}

export interface MoveChoice<Structured extends Move = Move> {
  readonly move: Structured;
  readonly label: string;
  readonly selections: readonly ActionIndex[];
}

export interface ActionView {
  readonly vertices: readonly VertexIndex[];
  readonly options: readonly (MoveOption & { action: ActionIndex })[];
  readonly finish: ActionIndex;
  readonly canFinish: boolean;
  readonly finishLabel: string;
  readonly hint?: string;
}

export interface MoveInput<Position, Choice extends MoveChoice = MoveChoice> {
  inspect(position: Position, prefix: readonly ActionId[]): ActionView;
  decode(position: Position, actions: readonly ActionId[]): Choice;
  validate(position: Position, move: Move): Choice;
}

export const pass: Move<Record<string, never>> = { fields: {} };
export const vertex = (id: VertexId): VertexSelection => ({ kind: "vertex", id });
export const vertices = <const Ids extends readonly VertexId[]>(...ids: Ids): VertexList<Ids> => ({ kind: "vertices", ids });
export const option = <Id extends string>(id: Id): OptionSelection<Id> => ({ kind: "option", id });

export function inactiveActions(finish: ActionIndex): ActionView {
  return { vertices: [], options: [], finish, canFinish: false, finishLabel: "Finish" };
}
