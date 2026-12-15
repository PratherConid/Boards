import { gridIndex, type GridDimensions } from "../../core/grid.js";
import type { ChessGameConfig } from "./rules.js";

// The terminal's default board. The browser uses the selected Cleg board.
export const xiangqiBoard = {
  game: "chess", variant: "rectangular", dimensions: { width: 9, height: 10 },
} as const satisfies ChessGameConfig;
export const xiangqiOpening = { ...xiangqiBoard, opening: "xiangqi" } as const satisfies ChessGameConfig;

const standardDimensions = { width: 8, height: 8 } as const;

export function parseSquare(label: string, { width, height }: GridDimensions = standardDimensions): number | undefined {
  const match = /^([a-z]+)([1-9]\d*)$/i.exec(label);
  if (!match) return undefined;
  let file = 0;
  for (const letter of match[1].toUpperCase()) file = file * 26 + letter.charCodeAt(0) - 64;
  return gridIndex(file - 1, Number(match[2]) - 1, width, height);
}
