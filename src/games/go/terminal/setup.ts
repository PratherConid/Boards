import type { GameRequest } from "../../catalog.js";
import { standardGo } from "../config.js";

export function startGo(argument?: string): GameRequest {
  return { game: "go", rules: standardGo(Number(argument ?? 9)) };
}
