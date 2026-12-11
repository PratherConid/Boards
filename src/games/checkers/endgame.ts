import { crowned } from "./movement.js";

export function endgameDeadline(squares: readonly number[], ply: number, earlier?: number): number | undefined {
  const white = squares.filter(piece => piece > 0);
  const black = squares.filter(piece => piece < 0);
  const opponent = white.length === 1 && white[0] === crowned && black.includes(-crowned) ? black
    : black.length === 1 && black[0] === -crowned && white.includes(crowned) ? white : undefined;
  if (!opponent || opponent.length > 3) return earlier;
  return Math.min(earlier ?? Infinity, ply + (opponent.length === 3 ? 32 : 10));
}
