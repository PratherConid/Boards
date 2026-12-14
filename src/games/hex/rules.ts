import { engineRules } from "../../engine/adapter.js";

export interface HexGameConfig {
  readonly game: "hex";
  readonly size?: number;
  readonly swap?: boolean;
}

export const hexDefaults = { size: 11, swap: true } as const;

export function hexRules(size: number = hexDefaults.size, swap: boolean = hexDefaults.swap) {
  return engineRules({ game: "hex", size, swap });
}
