import type { GameConfig } from "../games/catalog.js";

const onlineRestrictions = new Map<GameConfig["game"], string>([
  ["quantum-go", "Quantum Go is available in local games."],
]);

export function onlineRestriction(game: string): string | undefined {
  return onlineRestrictions.get(game as GameConfig["game"]);
}
