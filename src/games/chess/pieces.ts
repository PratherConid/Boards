export const pawn = 1;
export const knight = 2;
export const bishop = 3;
export const rook = 4;
export const queen = 5;
export const king = 6;
export const white = 1;
export const black = -1;
export type Side = 1 | -1;
export const pieceNames = ["", "pawn", "knight", "bishop", "rook", "queen", "king"] as const;

export const seat = (side: Side): number => side === white ? 0 : 1;
export const opposite = (side: Side): Side => side === white ? black : white;
