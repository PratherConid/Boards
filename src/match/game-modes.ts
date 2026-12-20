import type { GameId } from "../games/catalog.js";
import { onlineRestriction as quantumGoRestriction } from "../games/quantum-go/online.js";

const onlineRestrictions = new Map<GameId, string>([
  ["quantum-go", quantumGoRestriction],
]);

export function onlineRestriction(game: string): string | undefined {
  return onlineRestrictions.get(game as GameId);
}
