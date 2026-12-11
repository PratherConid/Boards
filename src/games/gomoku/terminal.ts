import type { GomokuGameConfig } from "./rules.js";

export function startGomoku(size?: string): GomokuGameConfig {
  return { game: "gomoku", ...(size && { size: Number(size) }) };
}
