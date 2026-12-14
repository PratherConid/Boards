import { engineRules } from "../../engine/adapter.js";
import type { GoConfig, GoOptions } from "./config.js";

export function goRules(rules: GoConfig) {
  return engineRules<GoOptions>({ game: "go", rules });
}
