/** Tensor transport only. The model defines every learned operation. */
import type { InferenceSession, Tensor } from "onnxruntime-web";
import type { Checkpoint } from "./evaluators.js";

export type InferenceBackend = "wasm" | "webgpu";

interface GraphData {
  sources: number[];
  targets: number[];
  degree: number[];
  graph: number[];
  sizes: number[];
}

interface GridData {
  slots: number[];
  geometry: number[];
  cells: number;
}

export type Observation = { nodes: number[]; context: number[] } & (GraphData | GridData);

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

function feeds(ort: Runtime, input: Observation): Record<string, Tensor> {
  const matrix = (data: number[], rows: number) =>
    new ort.Tensor("float32", Float32Array.from(data), [rows, data.length / rows]);
  const indices = (data: number[]) =>
    new ort.Tensor("int64", BigInt64Array.from(data, BigInt), [data.length]);
  if ("slots" in input) {
    // Interactive analysis yields one observation at a time.
    return {
      nodes: matrix(input.nodes, input.slots.length),
      context: matrix(input.context, 1),
      slots: indices(input.slots),
      geometry: new ort.Tensor("float32", Float32Array.from(input.geometry),
        [1, input.cells, input.geometry.length / input.cells]),
    };
  }
  const vertices = input.degree.length;
  const boards = input.sizes.length;
  return {
    nodes: matrix(input.nodes, vertices),
    context: matrix(input.context, boards),
    sources: indices(input.sources),
    targets: indices(input.targets),
    degree: matrix(input.degree, vertices),
    graph: indices(input.graph),
    sizes: matrix(input.sizes, boards),
  };
}

async function create(model: Checkpoint, gpu: boolean) {
  const ort = await runtime(gpu);
  const session = await ort.InferenceSession.create(model.bytes, {
    executionProviders: gpu ? ["webgpu", "wasm"] : ["wasm"],
  });
  return { ort, session, gpu };
}

export class Network {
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
    const run = () => this.backend.session.run(feeds(this.backend.ort, input));
    let result;
    try { result = await run(); }
    catch (error) {
      if (!this.backend.gpu) throw error;
      console.warn("WebGPU failed to evaluate this graph, switching to WASM.", error);
      await this.release();
      this.backend = await create(this.model, false);
      result = await run();
    }
    const scores = (name: string) => {
      const tensor = result[name];
      if (tensor?.type !== "float32") throw new Error(`Invalid neural output '${name}'.`);
      return Array.from(tensor.data as Float32Array);
    };
    return { sites: scores("sites"), extras: scores("extras"), values: scores("values") };
  }
}
