import { sameRoot, type EngineReport, type Response, type SearchRequest, type SearchRoot } from "./protocol.js";

interface Port {
  send(request: SearchRequest): void;
  stop(): void;
}

type Spawn = (receive: (reply: Response) => void, failed: (message: string) => void) => Port;

/** One outstanding job per worker. Terminating the worker also interrupts
 * synchronous Rust searches. Late callbacks belong to the old port. */
export class AgentClient {
  private port?: Port;
  private resident: readonly string[] = [];
  private pending?: { root: SearchRoot; resolve: (analysis?: EngineReport) => void; reject: (error: Error) => void };

  constructor(private readonly spawn: Spawn) {}

  search(request: SearchRequest): Promise<EngineReport | undefined> {
    if (this.pending) this.stop();
    return new Promise((resolve, reject) => {
      if (!this.port) {
        const port = this.spawn(reply => {
          if (this.port !== port) return;
          const job = this.pending;
          if (!job) return;
          this.pending = undefined;
          this.resident = "resident" in reply ? reply.resident : [];
          if (!sameRoot(job.root, reply.root)) job.reject(new Error("Unexpected engine response for a different position."));
          else if ("error" in reply) job.reject(new Error(reply.error));
          else job.resolve(reply.analysis);
        }, message => {
          if (this.port !== port) return;
          this.pending?.reject(new Error(message));
          this.stop();
        });
        this.port = port;
      }
      this.pending = { root: request.root, resolve, reject };
      try {
        // Structured clone would otherwise copy the entire model every turn.
        const id = request.checkpoint?.id;
        const known = id !== undefined && id === request.settings.checkpointId && this.resident.includes(id);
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
    this.resident = [];
    this.pending?.resolve();
    this.pending = undefined;
    port?.stop();
  }
}
