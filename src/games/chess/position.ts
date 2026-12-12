import { gridIndex, type GridDimensions } from "../../core/grid.js";

export interface ChessDimensions extends GridDimensions {
  readonly wrapFiles?: boolean;
}

export const standardDimensions = { width: 8, height: 8 } as const;
export const isStandardBoard = ({ width, height, wrapFiles }: ChessDimensions) => width === 8 && height === 8 && !wrapFiles;

export function parseSquare(label: string, { width, height }: ChessDimensions = standardDimensions): number | undefined {
  if (!/^[a-p][1-9][0-9]?$/i.test(label)) return undefined;
  return gridIndex(label.toLowerCase().charCodeAt(0) - 97, Number(label.slice(1)) - 1, width, height);
}
