import type { GameConfig } from "../../games/catalog.js";
import { standardGo } from "../../games/go/config.js";

export function startGo(argument?: string): GameConfig {
  return { game: "go", rules: standardGo(Number(argument ?? 9)) };
}
