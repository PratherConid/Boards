import { pieceNames } from "./pieces.js";

export const programNames = ["base_definitions", ...pieceNames] as const;
export type ProgramName = typeof programNames[number];

export function programFile(name: ProgramName): string {
  return (name === "chariot" ? "rook" : name) + ".dl";
}
