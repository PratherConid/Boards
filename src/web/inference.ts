import { AgentClient } from "../ai/client.js";
import type { ReportProgress, SearchRequest } from "../ai/protocol.js";
import type { EngineChoice } from "../ai/types.js";
import { remoteSearch, type RemoteResult, type RemoteUpdate, type ServerInfo } from "../ai/remote.js";
import { OnlineClient } from "./online-client.js";

let info: ServerInfo | undefined;
let pending: Promise<void> | undefined;

export function serverInfo() { return info; }

/** Discovery sends no game data and never delays a browser-only search. */
export function discoverServer() {
  return pending ??= OnlineClient.restore().request<ServerInfo>("/ai")
    .then(found => { info = found; }, () => { info = undefined; })
    .finally(() => { pending = undefined; });
}

/** Exactly one active request, with the same cancellation behavior on
 * both hosts. Only the browser worker ever receives a local checkpoint. */
export class Inference {
  private readonly browser = new AgentClient((receive, failed) => {
    // Only forward the runtime preference. Match links and other page
    // parameters have no place in the worker URL.
    const url = new URL("/build/ai-worker.js", location.href);
    if (new URLSearchParams(location.search).get("inference") === "webgpu") {
      url.searchParams.set("inference", "webgpu");
    }
    const worker = new Worker(url, { type: "module" });
    worker.onmessage = event => receive(event.data);
    worker.onerror = event => failed(event.message || "The analysis worker could not start.");
    return { send: request => worker.postMessage(request), stop: () => worker.terminate() };
  });
  private remote?: AbortController;

  async search(host: EngineChoice["host"], request: SearchRequest, progress?: ReportProgress) {
    if (host === "browser") return this.browser.search(request, progress);
    const controller = this.remote = new AbortController();
    try {
      const client = OnlineClient.restore();
      const body = remoteSearch(request);
      if (body.operation === "continuous") {
        for await (const update of client.stream<RemoteUpdate>("/ai", body, controller.signal)) {
          if (controller.signal.aborted) return;
          if ("error" in update) throw new Error(update.error);
          if ("progress" in update) progress?.(update.progress);
          else {
            info = update.info;
            return update.report;
          }
        }
        throw new Error("The server stopped sending analysis.");
      }
      const result = await client.request<RemoteResult>("/ai", body, controller.signal);
      if (controller.signal.aborted) return;
      info = result.info;
      return result.report;
    } catch (error) {
      if (!controller.signal.aborted) throw error;
    } finally {
      if (this.remote === controller) this.remote = undefined;
    }
  }

  stop() {
    this.remote?.abort();
    this.browser.stop();
  }
}
