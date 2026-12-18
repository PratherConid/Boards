/** A FIFO for one worker or process. Cancelling a waiter releases its place
 * immediately. Only the job holding the resource may interrupt that resource. */
export class SearchQueue {
  private active = false;
  private readonly waiting = new Set<() => void>();

  constructor(private readonly interrupt: () => void) {}

  get size() { return this.waiting.size + Number(this.active); }

  private wait(signal: AbortSignal) {
    return new Promise<void>((resolve, reject) => {
      const enter = () => {
        signal.removeEventListener("abort", cancel);
        resolve();
      };
      const cancel = () => {
        this.waiting.delete(enter);
        reject(signal.reason);
      };
      this.waiting.add(enter);
      signal.addEventListener("abort", cancel, { once: true });
    });
  }

  async run<T>(signal: AbortSignal, job: () => Promise<T>): Promise<T> {
    signal.throwIfAborted();
    if (this.active) await this.wait(signal);
    else this.active = true;
    try {
      signal.throwIfAborted();
      signal.addEventListener("abort", this.interrupt, { once: true });
      return await job();
    } finally {
      signal.removeEventListener("abort", this.interrupt);
      const next = this.waiting.values().next().value;
      if (next) {
        this.waiting.delete(next);
        next();
      } else this.active = false;
    }
  }
}
