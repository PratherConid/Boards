import { gridIndex, type GridDimensions } from "../../core/grid.js";

const standardDimensions = { width: 8, height: 8 } as const;

export function parseSquare(label: string, { width, height }: GridDimensions = standardDimensions): number | undefined {
  const match = /^([a-z]+)([1-9]\d*)$/i.exec(label);
  if (!match) return undefined;
  let file = 0;
  for (const letter of match[1].toUpperCase()) file = file * 26 + letter.charCodeAt(0) - 64;
  return gridIndex(file - 1, Number(match[2]) - 1, width, height);
}
