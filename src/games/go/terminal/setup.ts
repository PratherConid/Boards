import type { GameConfig } from "../../catalog.js";
import { standardGo } from "../config.js";

export function startGo(argument?: string): GameConfig {
  return { game: "go", rules: standardGo(Number(argument ?? 9)) };
}
