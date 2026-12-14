export const programNames = ["move_independent", "pawn", "knight", "bishop", "rook", "queen", "king"] as const;
export type ProgramName = typeof programNames[number];
