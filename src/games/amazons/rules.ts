import { engineRules } from "../../engine/adapter.js";
import type { ChessLayout } from "../chess/board.js";

export const amazonPrograms = ["move_independent", "queen"] as const;
type Programs = Readonly<Record<typeof amazonPrograms[number], string>>;

type Start =
  | { readonly position?: string; readonly seed?: never }
  | { readonly seed: number; readonly position?: never };

type Options = (ChessLayout | { readonly variant?: never }) & Start & {
  readonly programs?: Partial<Programs>;
};

export type AmazonsGameConfig = { readonly game: "amazons" } & Options;
type Resolved = ChessLayout & { readonly game: "amazons"; readonly position: string; readonly programs: Programs };

export function amazonsRules(options: Options = {}) {
  return engineRules<Resolved>({ ...options, game: "amazons" });
}
