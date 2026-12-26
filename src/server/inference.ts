import type { Checkpoint } from "../ai/types.js";
import { startInference, type NativeInference, type NativePredictor } from "../engine/node.js";

export interface InferenceOptions {
  device: string;
  python?: string;
}

// Online turns and analysis each have one search lane. Bound outstanding
// work even if a cancelled search leaves a forward pass in flight.
const lanes = 2;

interface Slot {
  index: number;
  active: number;
  model?: { id: string; ready: Promise<NativePredictor> };
}

/** Checkpoint residency lasts only as long as its owning Python process. */
class Residents {
  private readonly slots: Slot[] = Array.from({ length: lanes }, (_, index) => ({ index, active: 0 }));

  constructor(readonly worker: NativeInference, private readonly device: string) {}

  async predict(file: Checkpoint, observation: string, signal: AbortSignal) {
    // At most one other lane is active. Prefer an empty slot, then the
    // least recently used idle one. Never replace weights under a search.
    const slot = this.slots.find(s => s.model?.id === file.id)
      ?? this.slots.find(s => !s.active && !s.model)
      ?? this.slots.find(s => !s.active);
    if (!slot) throw new Error("All inference slots are busy.");
    this.slots.splice(this.slots.indexOf(slot), 1);
    this.slots.push(slot);
    if (slot.model?.id !== file.id) {
      const ready = this.load(slot.index, file).catch(error => {
        slot.model = undefined;
        throw error;
      });
      slot.model = { id: file.id, ready };
    }
    slot.active++;
    try {
      const predictor = await slot.model.ready;
      if (!signal.aborted) return await predictor.predict(observation);
    } finally {
      slot.active--;
    }
  }

  private async load(index: number, file: Checkpoint) {
    console.log(`Loading AI model ${file.name} on ${this.device}.`);
    const model = await this.worker.load(index, file.bytes);
    console.log(`AI model ${file.name} ready on ${this.device}.`);
    return model;
  }
}

export class ServerInference {
  private residents?: Residents;
  private starting?: Promise<Residents>;
  private readonly pending = new Set<Promise<unknown>>();
  private closed = false;

  constructor(private readonly options: InferenceOptions, private readonly start = startInference) {
    if (!/^(cpu|cuda(?::[0-9]+)?)$/.test(options.device)) {
      throw new Error("Choose cpu, cuda or cuda:N for BOARDS_AI_DEVICE.");
    }
    if (options.python !== undefined && !options.python.trim()) throw new Error("BOARDS_AI_PYTHON is empty.");
  }

  private connect() {
    if (this.residents?.worker.running) return Promise.resolve(this.residents);
    if (this.starting) return this.starting;
    const { python = "python", device } = this.options;
    this.starting = this.start(python, device, lanes).then(worker => {
      console.log(`Server inference ready on ${device}.`);
      return this.residents = new Residents(worker, device);
    }).finally(() => { this.starting = undefined; });
    return this.starting;
  }

  warmup() {
    if (!this.closed) void this.connect().catch(error => console.error("Could not start server inference.", error));
  }

  async predict(file: Checkpoint, observation: string, signal: AbortSignal) {
    while (!this.closed && !signal.aborted && this.pending.size >= lanes) {
      await Promise.race(this.pending).catch(() => {});
    }
    if (this.closed || signal.aborted) throw new Error("Inference cancelled.");
    const run = this.connect().then(residents => {
      if (!this.closed && !signal.aborted) return residents.predict(file, observation, signal);
    });
    this.pending.add(run);
    try {
      return await run;
    } catch (error) {
      console.error(`AI inference failed for ${file.name} on ${this.options.device}.`, error);
      // OS and Python errors may include private server paths.
      throw new Error(`Neural inference failed on ${this.options.device}. Check the server log.`);
    } finally {
      this.pending.delete(run);
    }
  }

  async close() {
    this.closed = true;
    await Promise.allSettled([...this.pending, this.starting]);
    await this.residents?.worker.close();
    this.residents = undefined;
  }
}
