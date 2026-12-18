import { sameRoot, type EngineReport, type ReportProgress, type Response, type SearchRequest, type SearchRoot } from "./protocol.js";
import { engineCheckpointId } from "./settings.js";
import type { AlgorithmId } from "./types.js";

interface Port {
  send(request: SearchRequest): void;
  stop(): void;
}

type Spawn = (receive: (reply: Response) => void, failed: (message: string) => void) => Port;

/** One outstanding job per worker. Terminating the worker also interrupts
 * synchronous Rust searches. Late callbacks belong to the old port. */
export class AgentClient {
  private port?: Port;
  private resident?: { algorithm: AlgorithmId; ids: readonly string[] };
  private pending?: {
    root: SearchRoot;
    algorithm: AlgorithmId;
    progress?: ReportProgress;
    resolve: (report?: EngineReport) => void;
    reject: (error: Error) => void;
  };

  constructor(private readonly spawn: Spawn) {}

  search(request: SearchRequest, progress?: ReportProgress): Promise<EngineReport | undefined> {
    if (this.pending) this.stop();
    return new Promise((resolve, reject) => {
      if (!this.port) {
        const port = this.spawn(reply => {
          if (this.port !== port) return;
          const job = this.pending;
          if (!job) return;
          if (!sameRoot(job.root, reply.root)) {
            job.reject(new Error("Unexpected engine response for a different position."));
            this.stop();
            return;
          }
          if ("progress" in reply) {
            try { job.progress?.(reply.progress); }
            catch (error) {
              job.reject(error as Error);
              this.stop();
            }
            return;
          }
          this.pending = undefined;
          this.resident = undefined;
          if ("error" in reply) {
            // The worker may have rejected a partial update while its
            // external process is still writing the rest of the response.
            if (job.progress) this.stop();
            return job.reject(new Error(reply.error));
          }
          this.resident = { algorithm: job.algorithm, ids: reply.resident };
          job.resolve(reply.report);
        }, message => {
          if (this.port !== port) return;
          this.pending?.reject(new Error(message));
          this.stop();
        });
        this.port = port;
      }
      const { algorithm } = request.settings;
      this.pending = { root: request.root, algorithm, progress: request.operation === "continuous" ? progress : undefined, resolve, reject };
      try {
        // Only this algorithm's last successful reply can confirm residency.
        const id = request.checkpoint?.id;
        const known = id !== undefined && id === engineCheckpointId(request.settings)
          && algorithm === this.resident?.algorithm && this.resident.ids.includes(id);
        this.port.send(known ? { ...request, checkpoint: undefined } : request);
      } catch (error) {
        this.pending = undefined;
        this.stop();
        reject(error);
      }
    });
  }

  stop() {
    const port = this.port;
    this.port = undefined;
    this.resident = undefined;
    this.pending?.resolve();
    this.pending = undefined;
    port?.stop();
  }
}
