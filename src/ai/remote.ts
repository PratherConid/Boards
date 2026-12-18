import type { CheckpointInfo, EngineSettings, ExternalEngines } from "./types.js";
import type { RecordEvent } from "../core/game-tree.js";
import type { GameConfig } from "../games/catalog.js";
import type { SearchRequest } from "./protocol.js";

/** Public host capabilities. The server retains the files and launch details. */
export interface ServerInfo {
  version: string;
  checkpoints: Readonly<Record<string, readonly CheckpointInfo[]>>;
  engines: Readonly<Record<string, ExternalEngines>>;
}

/** An explicit projection prevents local weights, credentials, match IDs
 * and unrelated game branches from entering an analysis request. */
export interface RemoteSearch {
  config: GameConfig;
  line: readonly RecordEvent[];
  actor: number;
  prefix: readonly number[];
  settings: EngineSettings;
  timeMs?: number;
}

export function remoteSearch(request: SearchRequest): RemoteSearch {
  const { config, line, settings, root, stopAt } = request;
  return {
    config, line, settings, actor: root.actor, prefix: root.prefix,
    timeMs: stopAt === undefined ? undefined : Math.max(0, stopAt - Date.now()),
  };
}
