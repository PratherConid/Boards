import type { Move } from "../core/move.js";
import type { GameConfig, OpenGame } from "../games/catalog.js";
import { goMoveLabel } from "../games/go/web/history.js";

type MoveLabel = (info: OpenGame["info"], move: Move) => HTMLElement | undefined;

export const moveLabels: ReadonlyMap<string, MoveLabel> = new Map<GameConfig["game"], MoveLabel>([
  ["go", goMoveLabel],
]);
