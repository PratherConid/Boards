import { option, vertices, type ActionId, type Move, type MoveChoice, type OptionSelection, type VertexList } from "../../core/move.js";

export type OpeningMove = Move<{ opening: VertexList; choice?: OptionSelection<"extend"> }>
  | Move<{ color: OptionSelection<"black" | "white"> }>;

export type OpeningPhase = "place-three" | "respond" | "final-choice" | "play";
export const swapOptions = [
  { id: "black", label: "Play Black" },
  { id: "white", label: "Play White" },
  { id: "extend", label: "Add two stones" },
] as const;

export function openingChoices(
  phase: Exclude<OpeningPhase, "play">, size: number, empty: readonly number[], prefix: readonly ActionId[],
): { next: readonly ActionId[]; complete?: MoveChoice<OpeningMove> } {
  const start = phase === "place-three";
  if (!prefix.length) {
    return { next: start ? empty : phase === "respond" && empty.length >= 2 ? [size, size + 1, size + 2] : [size, size + 1] };
  }
  const first = prefix[0];
  if (!start && (first === size || first === size + 1) && prefix.length === 1) {
    const color = swapOptions[first === size ? 0 : 1];
    return { next: [], complete: { selections: prefix, label: color.label, move: { fields: { color: option(color.id) } } } };
  }
  if (!start && (phase !== "respond" || first !== size + 2)) return { next: [] };
  const selected = start ? prefix : prefix.slice(1);
  const picks = start ? 3 : 2;
  if (selected.length > picks || new Set(selected).size !== selected.length || selected.some(id => !empty.includes(id))) return { next: [] };
  if (selected.length === picks) {
    const fields: OpeningMove["fields"] = start ? { opening: vertices(...selected) }
      : { choice: option("extend"), opening: vertices(...selected) };
    return { next: [], complete: { selections: prefix, label: start ? "Swap2 opening" : "Swap2 extension", move: { fields } } };
  }
  return { next: empty.filter(id => !selected.includes(id)) };
}

export function openingSelections(size: number, move: Move): readonly ActionId[] {
  const color = move.fields.color;
  if (color?.kind === "option") {
    if (color.id === "black") return [size];
    if (color.id === "white") return [size + 1];
  }
  const opening = move.fields.opening;
  if (opening?.kind === "vertices") return move.fields.choice ? [size + 2, ...opening.ids] : opening.ids;
  return [];
}
