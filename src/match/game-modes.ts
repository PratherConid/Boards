import type { GameConfig } from "../games/catalog.js";
import { onlineRestriction as quantumGoRestriction } from "../games/quantum-go/online.js";

const onlineRestrictions = new Map<GameConfig["game"], string>([
  ["quantum-go", quantumGoRestriction],
]);

export function onlineRestriction(game: string): string | undefined {
  return onlineRestrictions.get(game as GameConfig["game"]);
}
