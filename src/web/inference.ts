import { AgentClient } from "../ai/client.js";
import type { EngineReport, ReportProgress, SearchRequest } from "../ai/protocol.js";
import type { EngineChoice } from "../ai/types.js";
import { remoteSearch, type ServerInfo } from "../ai/remote.js";
import { OnlineClient } from "./online-client.js";

let info: ServerInfo | undefined;
let pending: Promise<void> | undefined;

export function serverInfo() { return info; }

/** Discovery sends no game data and never delays a browser-only search. */
export function discoverServer() {
  return pending ??= OnlineClient.restore().request("serverInfo", {})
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

  async search(host: EngineChoice["host"], request: SearchRequest, progress?: ReportProgress):
    Promise<{ report: EngineReport; serverVersion?: string } | undefined> {
    if (host === "browser") {
      const report = await this.browser.search(request, progress);
      if (report) return { report };
      return;
    }
    const controller = this.remote = new AbortController();
    try {
      const client = OnlineClient.restore();
      for await (const update of client.analyze(remoteSearch(request), controller.signal)) {
        if (controller.signal.aborted) return;
        if ("error" in update) throw new Error(update.error);
        if ("progress" in update) progress?.(update.progress);
        else {
          if (info?.version !== update.serverVersion) {
            info = undefined;
            void discoverServer();
          }
          return update;
        }
      }
      throw new Error("The server stopped sending analysis.");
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
