import { SearchQueue } from "../search-queue.js";
import { EngineProcess, type Launch } from "./process.js";

export interface EngineTask<T> {
  readonly key: string;
  launch(): Launch;
  /** Runs once per cold start, under the same lease and deadline as the turn. */
  initialize?(process: EngineProcess): Promise<void>;
  run(process: EngineProcess): Promise<T>;
}

/** Live moves and private reviews share one process slot. A lease spans the
 * entire replay and move, so callers cannot interleave protocol commands. */
export class EnginePool {
  private current?: { key: string; process: EngineProcess };
  private idle?: ReturnType<typeof setTimeout>;
  private readonly queue = new SearchQueue(() => { void this.current?.process.close(); });
  private readonly shutdown = new AbortController();

  constructor(private readonly idleMs = 120_000) {}

  async run<T>(task: EngineTask<T>, cancelled: AbortSignal, deadline: number): Promise<T> {
    const timeout = AbortSignal.timeout(Math.max(0, Math.ceil(deadline - Date.now())));
    const signal = AbortSignal.any([cancelled, this.shutdown.signal, timeout]);
    try {
      return await this.queue.run(signal, () => this.execute(task, signal, deadline));
    } catch (error) {
      if (timeout.aborted) throw new Error("External engine deadline exceeded.");
      throw error;
    }
  }

  private async execute<T>(task: EngineTask<T>, signal: AbortSignal, deadline: number) {
    if (Date.now() >= deadline) throw new Error("External engine deadline exceeded.");
    clearTimeout(this.idle);
    try {
      if (this.current?.key !== task.key || !this.current.process.alive) {
        await this.discard();
        signal.throwIfAborted();
        this.current = { key: task.key, process: new EngineProcess(task.launch()) };
        await task.initialize?.(this.current.process);
      }
      signal.throwIfAborted();
      const result = await task.run(this.current.process);
      signal.throwIfAborted();
      this.idle = setTimeout(() => { void this.discard(); }, this.idleMs);
      this.idle.unref();
      return result;
    } catch (error) {
      await this.discard();
      throw error;
    }
  }

  private async discard() {
    const previous = this.current;
    if (!previous) return;
    await previous.process.close();
    if (this.current === previous) this.current = undefined;
  }

  async close() {
    clearTimeout(this.idle);
    this.shutdown.abort();
    await this.discard();
  }
}
