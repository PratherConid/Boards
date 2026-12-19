import type { GameConfig, OpenGame } from "../games/catalog.js";
import { availableEvaluators } from "./evaluators.js";
import { externalOptions } from "./external-settings.js";
import type { CheckpointInfo, EngineOptions, ExternalEngines } from "./types.js";

export interface EngineGame {
  readonly config: GameConfig;
  readonly game: OpenGame;
}

/** Setup, live seats and analysis derive the same choices from a resolved
 * game. File discovery never determines which algorithms the game supports. */
export function engineOptions({ config, game }: EngineGame, files?: readonly CheckpointInfo[],
  external?: ExternalEngines): EngineOptions {
  const info = game.info;
  const evaluators = availableEvaluators(info.evaluators, files);
  return external ? { evaluators, ...externalOptions(config, info.board, external) } : { evaluators };
}
