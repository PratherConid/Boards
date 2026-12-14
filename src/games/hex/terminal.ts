import type { HexGameConfig } from "./rules.js";

export function startHex(size?: string): HexGameConfig {
  return { game: "hex", ...(size && { size: Number(size) }) };
}
