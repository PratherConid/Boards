import type { Checkpoint } from "../ai/types.js";
import { loadPredictor, type NativePredictor } from "../engine/node.js";

export interface InferenceOptions {
  device: string;
  python?: string;
}

interface Resident {
  ready: Promise<NativePredictor>;
  active: number;
}

/** A server has two search lanes. Share equal models and keep the last two
 * resident so alternating seats do not have to start Python on every turn. */
export class ServerInference {
  private readonly models = new Map<string, Resident>();
  private readonly pending = new Set<Promise<unknown>>();
  private closed = false;

  constructor(private readonly options: InferenceOptions, private readonly load = loadPredictor) {
    if (!/^(cpu|cuda(?::[0-9]+)?)$/.test(options.device)) {
      throw new Error("Choose cpu, cuda or cuda:N for BOARDS_AI_DEVICE.");
    }
    if (options.python !== undefined && !options.python.trim()) throw new Error("BOARDS_AI_PYTHON is empty.");
  }

  private async open(file: Checkpoint, previous?: Resident) {
    // Release old weights before allocating another model on this device.
    if (previous) await previous.ready.then(p => p.close());
    const { python = "python", device } = this.options;
    console.log(`Loading AI model ${file.name} on ${device}.`);
    const predictor = await this.load(python, device, file.bytes);
    console.log(`AI model ${file.name} ready on ${device}.`);
    return predictor;
  }

  private acquire(file: Checkpoint) {
    const current = this.models.get(file.id);
    if (current) {
      this.models.delete(file.id);
      this.models.set(file.id, current);
      return current;
    }
    let previous: Resident | undefined;
    if (this.models.size === 2) {
      const idle = [...this.models].find(([, model]) => !model.active);
      if (!idle) return;
      this.models.delete(idle[0]);
      previous = idle[1];
    }
    const entry = { ready: this.open(file, previous), active: 0 };
    this.models.set(file.id, entry);
    return entry;
  }

  async predict(file: Checkpoint, observation: string, signal: AbortSignal) {
    let entry: Resident | undefined;
    while (!this.closed && !signal.aborted && !(entry = this.acquire(file))) {
      // A cancelled search can still have a forward pass in flight.
      await Promise.race(this.pending).catch(() => {});
    }
    if (!entry) throw new Error("Inference cancelled.");
    entry.active++;
    const run = this.evaluate(entry, file, observation, signal);
    this.pending.add(run);
    try {
      return await run;
    } finally {
      entry.active--;
      this.pending.delete(run);
    }
  }

  private async evaluate(entry: Resident, file: Checkpoint, observation: string, signal: AbortSignal) {
    let predictor: NativePredictor | undefined;
    try {
      predictor = await entry.ready;
      if (!this.closed && !signal.aborted) return await predictor.predict(observation);
    } catch (error) {
      if (this.models.get(file.id) === entry) {
        this.models.delete(file.id);
        console.error(`AI inference failed for ${file.name} on ${this.options.device}.`, error);
        await predictor?.close();
      }
      // OS and Python errors may include private server paths.
      throw new Error(`Neural inference failed on ${this.options.device}. Check the server log.`);
    }
  }

  async close() {
    this.closed = true;
    await Promise.allSettled(this.pending);
    await Promise.allSettled([...this.models.values()].map(async entry => (await entry.ready).close()));
    this.models.clear();
  }
}
