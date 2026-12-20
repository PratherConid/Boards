import { engineRules } from "../../engine/adapter.js";

export interface HexGameConfig {
  readonly game: "hex";
  readonly size?: number;
  readonly swap?: boolean;
}

export function hexRules(size?: number, swap?: boolean) {
  return engineRules({ game: "hex", size, swap });
}
