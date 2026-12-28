/** Browser, terminal, and standalone server inference with ONNX Runtime Web. */
import type { InferenceSession, Tensor } from "onnxruntime-web";
import type { Inference, Observation, Predictor } from "./inference.js";
import type { Checkpoint } from "./types.js";

export type InferenceBackend = "wasm" | "webgpu";

type Runtime = typeof import("onnxruntime-web");

async function runtime(gpu: boolean): Promise<Runtime> {
  // Keep the runtime out of both UI bundles. Loading it in the search worker
  // also lets terminating that worker interrupt a pending forward pass.
  const browser = typeof self !== "undefined";
  const filename = gpu ? "ort.webgpu.min.mjs" : "ort.wasm.min.mjs";
  const module = browser ? new URL(filename, import.meta.url).href : "onnxruntime-web";
  const ort = await import(module) as Runtime;
  ort.env.wasm.numThreads = 1;
  if (browser) ort.env.wasm.wasmPaths = new URL(".", import.meta.url).href;
  return ort;
}

function feeds(ort: Runtime, model: Checkpoint, input: Observation): Record<string, Tensor> {
  const counts = "slots" in input
    ? { vertices: input.slots.length, boards: 1, edges: 0 }
    : { vertices: input.degree.length, boards: input.sizes.length, edges: input.sources.length };
  const feeds: Record<string, Tensor> = {};
  for (const { name, dtype, axis, dims } of model.inputs) {
    const data: unknown = input[name as keyof Observation];
    if (!Array.isArray(data)) throw new Error(`Missing tensor '${name}'.`);
    const shape = [counts[axis], ...dims];
    feeds[name] = dtype === "int64"
      ? new ort.Tensor(dtype, BigInt64Array.from(data, BigInt), shape)
      : new ort.Tensor(dtype, Float32Array.from(data), shape);
  }
  return feeds;
}

async function create(model: Checkpoint, gpu: boolean) {
  const ort = await runtime(gpu);
  const session = await ort.InferenceSession.create(model.bytes, {
    executionProviders: gpu ? ["webgpu", "wasm"] : ["wasm"],
  });
  return { ort, session, gpu };
}

export class Network implements Predictor {
  private constructor(readonly model: Checkpoint, private backend: {
    ort: Runtime; session: InferenceSession; gpu: boolean;
  }) {}

  static async load(model: Checkpoint, backend: InferenceBackend) {
    if (backend === "webgpu" && typeof navigator !== "undefined" && "gpu" in navigator) {
      try { return new Network(model, await create(model, true)); }
      catch (error) { console.warn("WebGPU unavailable, loading the WASM runtime.", error); }
    }
    return new Network(model, await create(model, false));
  }

  release() { return this.backend.session.release(); }

  async predict(input: Observation) {
    const run = () => this.backend.session.run(feeds(this.backend.ort, this.model, input));
    let result;
    try { result = await run(); }
    catch (error) {
      if (!this.backend.gpu) throw error;
      console.warn("WebGPU failed to evaluate this graph, switching to WASM.", error);
      await this.release();
      this.backend = await create(this.model, false);
      result = await run();
    }
    const read = (name: string) => {
      const tensor = result[name];
      if (tensor?.type !== "float32") throw new Error(`Invalid neural output '${name}'.`);
      return Array.from(tensor.data as Float32Array);
    };
    return {
      sites: read("sites"), extras: read("extras"),
      ...(result.pairwiseAhead && { pairwiseAhead: read("pairwiseAhead") }),
      ...(result.scoreMarginDistribution && { scoreMarginDistribution: read("scoreMarginDistribution") }),
      ...(result.scores && { scores: read("scores") }),
    };
  }
}

/** One backend per worker. Retain at most the two most recently used
 * sessions, so alternating seats can share weights across independent trees. */
export class Networks implements Inference {
  private readonly loaded = new Map<string, Network>();

  constructor(private readonly backend: InferenceBackend = "wasm") {}

  resident() { return [...this.loaded.keys()]; }

  async select(id: string, model?: Checkpoint): Promise<Predictor> {
    const current = this.loaded.get(id);
    if (current) {
      this.loaded.delete(id);
      this.loaded.set(id, current);
      return current;
    }
    if (!model) throw new Error("The selected model is unavailable.");
    // Let Rust check the game and model specification before loading weights.
    let network: Network | undefined;
    return { model, predict: async input => (network ??= await this.load(model)).predict(input) };
  }

  private async load(model: Checkpoint) {
    if (this.loaded.size >= 2) {
      const oldest = this.loaded.values().next().value!;
      this.loaded.delete(oldest.model.id);
      await oldest.release();
    }
    const network = await Network.load(model, this.backend);
    this.loaded.set(model.id, network);
    return network;
  }
}
