import type { VertexId } from "./board.js";

export type VertexSelection = { readonly kind: "vertex"; readonly id: VertexId };
export type VertexList<Ids extends readonly VertexId[] = readonly VertexId[]> = { readonly kind: "vertices"; readonly ids: Ids };
export type OptionSelection<Id extends string = string> = { readonly kind: "option"; readonly id: Id };
export type Selection = VertexSelection | VertexList | OptionSelection;

export type MoveFields = Readonly<Record<string, Selection>>;

export interface Move<Fields extends MoveFields = MoveFields> {
  readonly fields: Readonly<Fields>;
}

export type ActionId = number;
export const actionVersion = 1;

export interface MoveOption {
  readonly id: string;
  readonly label: string;
}

export interface MoveChoice<Structured extends Move = Move> {
  readonly move: Structured;
  readonly label: string;
  readonly selections: readonly ActionId[];
}

export interface ActionView {
  readonly vertices: readonly VertexId[];
  readonly options: readonly (MoveOption & { action: ActionId })[];
  readonly finish: ActionId;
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

function selectionKey(selection: unknown): unknown {
  if (!selection || typeof selection !== "object" || Array.isArray(selection)) throw new Error("Invalid move selection.");
  const field = selection as Partial<Selection>;
  if (Object.keys(field).length !== 2) throw new Error("Invalid move selection.");
  if (field.kind === "vertex" && Number.isSafeInteger(field.id)) return [field.kind, field.id];
  if (field.kind === "option" && typeof field.id === "string") return [field.kind, field.id];
  if (field.kind === "vertices" && Array.isArray(field.ids) && field.ids.every(Number.isSafeInteger)) {
    return [field.kind, field.ids];
  }
  throw new Error("Invalid move selection.");
}

export function moveKey(move: unknown): string {
  if (!move || typeof move !== "object" || Object.keys(move).length !== 1) throw new Error("Invalid move.");
  const fields = (move as Partial<Move>).fields;
  if (!fields || typeof fields !== "object" || Array.isArray(fields)) throw new Error("Invalid move fields.");
  return JSON.stringify(Object.keys(fields).sort().map(name => [name, selectionKey(fields[name])]));
}

function matchesPrefix(choice: MoveChoice, prefix: readonly ActionId[]): boolean {
  return choice.selections.length >= prefix.length && prefix.every((action, index) => choice.selections[index] === action);
}

function continuations(choices: readonly MoveChoice[], prefix: readonly ActionId[]) {
  const next = new Set<ActionId>();
  let complete: MoveChoice | undefined;
  for (const choice of choices) {
    if (!matchesPrefix(choice, prefix)) continue;
    if (choice.selections.length === prefix.length) complete = choice;
    else next.add(choice.selections[prefix.length]);
  }
  return { next: [...next], complete };
}

export function actionView(
  vertexCount: number, palette: readonly MoveOption[], next: readonly ActionId[] = [], complete?: MoveChoice,
): ActionView {
  return {
    vertices: [...next].filter(id => id < vertexCount),
    options: palette.flatMap((entry, i) => next.includes(vertexCount + i) ? [{ ...entry, action: vertexCount + i }] : []),
    finish: vertexCount + palette.length,
    canFinish: complete !== undefined,
    finishLabel: complete && Object.keys(complete.move.fields).length === 0 ? "Pass" : "Finish",
  };
}

function finishedPrefix(actions: readonly ActionId[], finish: ActionId): readonly ActionId[] {
  if (!Array.isArray(actions) || actions.at(-1) !== finish || !actions.every(Number.isSafeInteger)) {
    throw new Error("The action sequence must end with Finish.");
  }
  return actions.slice(0, -1);
}

export function enumeratedInput<Position extends object, Choice extends MoveChoice>(
  vertexCount: number, palette: readonly MoveOption[], choices: (position: Position) => readonly Choice[],
): MoveInput<Position, Choice> {
  let indexed: { position: Position; choices: Map<string, Choice> } | undefined;
  return {
    inspect(position, prefix) {
      const { next, complete } = continuations(choices(position), prefix);
      return actionView(vertexCount, palette, next, complete);
    },
    decode(position, actions) {
      const prefix = finishedPrefix(actions, vertexCount + palette.length);
      const choice = choices(position).find(item => item.selections.length === prefix.length && matchesPrefix(item, prefix));
      if (!choice) throw new Error("That action sequence is incomplete or illegal.");
      return choice;
    },
    validate(position, move) {
      if (indexed?.position !== position) {
        indexed = { position, choices: new Map(choices(position).map(choice => [moveKey(choice.move), choice])) };
      }
      const choice = indexed.choices.get(moveKey(move));
      if (!choice) throw new Error("That move is illegal.");
      return choice;
    },
  };
}

export function incrementalInput<Position, Choice extends MoveChoice>(
  vertexCount: number, palette: readonly MoveOption[],
  continuations: (position: Position, prefix: readonly ActionId[]) => { next: readonly ActionId[]; complete?: Choice; hint?: string },
  selections: (position: Position, move: Move) => readonly ActionId[],
): MoveInput<Position, Choice> {
  return {
    inspect(position, prefix) {
      const { next, complete, hint } = continuations(position, prefix);
      const view = actionView(vertexCount, palette, next, complete);
      return hint ? { ...view, hint } : view;
    },
    decode(position, actions) {
      const prefix = finishedPrefix(actions, vertexCount + palette.length);
      const { complete } = continuations(position, prefix);
      if (!complete) throw new Error("That action sequence is incomplete or illegal.");
      return complete;
    },
    validate(position, move) {
      const key = moveKey(move);
      const { complete } = continuations(position, selections(position, move));
      if (!complete || moveKey(complete.move) !== key) throw new Error("That move is illegal.");
      return complete;
    },
  };
}
