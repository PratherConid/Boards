import type { OpenGame } from "../games/catalog.js";
import { availableEvaluators } from "./evaluators.js";
import { externalOptions } from "./external-settings.js";
import type { CheckpointInfo, EngineOptions, ExternalEngines } from "./types.js";

/** Setup, live seats and analysis derive the same choices from a resolved
 * game. File discovery never determines which algorithms the game supports. */
export function engineOptions(game: OpenGame, files?: readonly CheckpointInfo[],
  external?: ExternalEngines): EngineOptions {
  const { config, info } = game;
  const evaluators = availableEvaluators(info.evaluators, files);
  return external ? { evaluators, ...externalOptions(config, info.board, external) } : { evaluators };
}
