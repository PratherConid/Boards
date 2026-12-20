import { engineRules } from "../../engine/adapter.js";
import type { GoConfig } from "./config.js";

export function goRules(rules: GoConfig) {
  return engineRules({ game: "go", rules });
}
