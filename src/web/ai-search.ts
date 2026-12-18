import { checkpointFor } from "../ai/evaluators.js";
import { AnalysisCache, type AnalysisKey } from "../ai/cache.js";
import { requestSearch, searchRoot } from "../match/engine.js";
import type { EngineChoice } from "../ai/types.js";
import { Inference, serverInfo } from "./inference.js";
import type { MatchAccess } from "./match-access.js";

export interface Position {
  match: MatchAccess;
  node: number;
  draft: readonly number[];
}

function key({ match, node, draft }: Position, choice: EngineChoice): AnalysisKey {
  const model = !choice.checkpointId ? undefined
    : choice.host === "server" ? serverInfo()?.version : checkpointFor(match.localAI.checkpoints, choice);
  return { game: match.session.game, node, prefix: [...draft], settings: choice, host: choice.host, model };
}

export class AiSearch {
  private readonly cache = new AnalysisCache();
  private readonly inference = new Inference();

  lookup(position: Position, choice: EngineChoice) {
    return this.cache.get(key(position, choice));
  }

  stop() { this.inference.stop(); }

  start(position: Position, choice: EngineChoice, play: boolean, refresh: boolean) {
    const { match, node, draft } = position;
    const { host, ...settings } = choice;
    const target = key(position, choice);
    const cached = !refresh && this.cache.get(target);
    if (cached) {
      const root = searchRoot(match.id, match.session, node, draft);
      return { root, result: Promise.resolve(cached), cached: true };
    }
    const task = requestSearch(match.id, match.session, node, settings, draft, play ? match.clockTime() : undefined);
    const checkpoint = typeof target.model === "object" ? target.model : undefined;
    const result = this.inference.search(host, { ...task, checkpoint, includeOwnership: true }).then(report => {
      if (match.session.game !== target.game) return;
      if (report) {
        if (host === "server" && settings.checkpointId) target.model = serverInfo()?.version;
        this.cache.put(target, report);
      }
      return report;
    });
    return { root: task.root, result, cached: false };
  }
}
