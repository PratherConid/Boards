import type { GameConfig, OpenGame } from "../games/catalog.js";
import { gtpCompatibility } from "../games/go/gtp/compatibility.js";
import { availableEvaluators } from "./evaluators.js";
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
  const evaluators = availableEvaluators(info, files);
  if (config.game !== "go" || !external) return { evaluators };
  const { error } = gtpCompatibility(config.rules, info.board);
  return { evaluators, gtp: { engines: external.gtp ?? [], issue: error } };
}
