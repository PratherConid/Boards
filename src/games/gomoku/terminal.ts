import type { GomokuGameConfig } from "./rules.js";

export function startGomoku(size?: string, winLength?: string): GomokuGameConfig {
  return {
    game: "gomoku",
    ...(size !== undefined && { size: Number(size) }),
    ...(winLength !== undefined && { winLength: Number(winLength) }),
  };
}
