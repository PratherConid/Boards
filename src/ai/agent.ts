import type { EngineReport, ReportProgress, Response, SearchRequest } from "./protocol.js";
import type { AlgorithmId } from "./types.js";

/** One instance per algorithm per worker. Only the match host can commit a move. */
export interface Algorithm<Id extends AlgorithmId> {
  search(request: SearchRequest<Id>, progress?: ReportProgress): Promise<EngineReport<Id>>;
  resident?(): readonly string[];
}

type Algorithms = { [Id in AlgorithmId]?: Algorithm<Id> };

export class SearchAgent {
  constructor(private readonly algorithms: Algorithms) {}

  async search<Id extends AlgorithmId>(request: SearchRequest<Id>, progress?: ReportProgress): Promise<EngineReport<Id>> {
    const id: Id = request.settings.algorithm;
    const algorithm = Object.hasOwn(this.algorithms, id) && this.algorithms[id];
    if (!algorithm) throw new Error("This AI algorithm is unavailable on this host.");
    return algorithm.search(request, progress);
  }

  async respond(request: SearchRequest, progress?: ReportProgress): Promise<Response> {
    try {
      const report = await this.search(request, progress);
      const resident = this.algorithms[request.settings.algorithm]?.resident?.() ?? [];
      return { root: request.root, report, resident };
    } catch (error) {
      return { root: request.root, error: error instanceof Error ? error.message : String(error) };
    }
  }
}
