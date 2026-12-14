import { option, vertex, type Move, type OptionSelection, type VertexSelection } from "../../core/move.js";

export const stoneId = (color: number) => `stone-${color}` as const;
export type GoPlacement = Move<{ at: VertexSelection; stone: OptionSelection<ReturnType<typeof stoneId>> }>;

export function placeStone(at: number, stone: number): GoPlacement {
  return { fields: { at: vertex(at), stone: option(stoneId(stone)) } };
}
