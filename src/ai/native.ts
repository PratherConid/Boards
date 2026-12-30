import { recordKey } from "../core/record.js";
import { SearchAgent } from "./agent.js";
import type { Inference } from "./inference.js";
import { Networks, type InferenceBackend } from "./onnx-runtime.js";
import { NativeMcts } from "./mcts.js";
import type { ChosenMove, SearchRequest } from "./protocol.js";
import type { SamplingId } from "./types.js";
import { lineClient } from "../engine/transport.js";

/** Algorithms running in the same worker share the branch and its search tree. */
export class WorkerGame {
  private current?: { identity: string; client: ReturnType<typeof lineClient> };

  sync({ root, config, line }: SearchRequest) {
    const identity = recordKey([root.match, config]);
    if (this.current?.identity !== identity) {
      this.current = { identity, client: lineClient(config) };
    }
    const { client } = this.current;
    const { status } = client.replay(line);
    if (status.kind !== "decision" || status.actor !== root.actor) throw new Error("The search root has changed.");
    return client;
  }
}

export function nativeAlgorithms(line: WorkerGame, inference: Inference = new Networks()) {
  const sampling = {
    async search(request: SearchRequest<SamplingId>): Promise<ChosenMove<never>> {
      const choice = line.sync(request).sample({ algorithm: request.settings.algorithm,
        seed: request.seed, actions: request.root.prefix });
      return { choice, sampled: true };
    },
  };
  return {
    mcts: new NativeMcts(line, inference),
    random: sampling,
    "random-no-eye-fill": sampling,
  };
}

export function nativeAgent(backend?: InferenceBackend) {
  return new SearchAgent(nativeAlgorithms(new WorkerGame(), new Networks(backend)));
}
