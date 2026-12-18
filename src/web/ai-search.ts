import { checkpointFor } from "../ai/evaluators.js";
import { engineCheckpointId } from "../ai/settings.js";
import { AnalysisCache, type AnalysisKey } from "../ai/cache.js";
import type { ReportProgress, SearchOperation } from "../ai/protocol.js";
import { requestSearch, searchRoot } from "../match/engine.js";
import type { EngineChoice } from "../ai/types.js";
import { Inference, serverInfo } from "./inference.js";
import { browserModels } from "./browser-models.js";
import type { MatchAccess } from "./match-access.js";

export interface Position {
  match: MatchAccess;
  node: number;
  draft: readonly number[];
}

function key({ match, node, draft }: Position, choice: EngineChoice): AnalysisKey {
  const { host, ...settings } = choice;
  const serverVersion = host === "server" ? serverInfo()?.version : undefined;
  return { game: match.session.game, node, prefix: [...draft], settings, host, serverVersion };
}

interface SearchOptions {
  operation: SearchOperation;
  live: boolean;
  refresh: boolean;
  progress?: ReportProgress;
}

export class AiSearch {
  private readonly cache = new AnalysisCache();
  private readonly inference = new Inference();

  lookup(position: Position, choice: EngineChoice) {
    return this.cache.get(key(position, choice));
  }

  stop() { this.inference.stop(); }

  start(position: Position, choice: EngineChoice, { operation, live, refresh, progress }: SearchOptions) {
    const { match, node, draft } = position;
    const target = key(position, choice);
    const { settings } = target;
    const { host } = choice;
    const cached = !refresh && this.cache.reusable(target);
    if (cached) {
      const root = searchRoot(match.id, match.session, node, draft);
      return { root, result: Promise.resolve(cached), cached: true };
    }
    const task = requestSearch(match.id, match.session, node, settings, draft, operation, live ? match.clockTime() : undefined);
    const id = engineCheckpointId(settings);
    const checkpoint = host === "browser" ? checkpointFor(browserModels.get(match.session.game.info.id), id) : undefined;
    const result = this.inference.search(host, { ...task, checkpoint, includeOwnership: true }, progress).then(report => {
      if (match.session.game !== target.game) return;
      if (report) {
        if (host === "server") target.serverVersion = serverInfo()?.version;
        this.cache.put(target, report);
      }
      return report;
    });
    return { root: task.root, result, cached: false };
  }
}
