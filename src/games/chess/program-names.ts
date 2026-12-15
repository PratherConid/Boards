export const programNames = ["base_definitions", "pawn", "knight", "bishop", "rook", "queen", "king", "cannon", "elephant", "horse"] as const;
export type ProgramName = typeof programNames[number];
