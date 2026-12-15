import { pieceNames } from "./pieces.js";

export const programNames = ["base_definitions", ...pieceNames] as const;
export type ProgramName = typeof programNames[number];
