import { parentPort, workerData } from "node:worker_threads";
import { SearchAgent } from "../ai/agent.js";
import { nativeAlgorithms, WorkerGame } from "../ai/native.js";
import type { ExternalId, ExternalResult, ExternalTurn, ExternalUpdate } from "../ai/external.js";
import type { Response, SearchRequest } from "../ai/protocol.js";
import { uciMove } from "../games/chess/uci/turn.js";
import { gtpMove } from "../games/go/gtp/turn.js";
import type { ExternalReply, WorkerContext } from "./engine-worker.js";
import { serverNetworks } from "./inference-channel.js";

const { external, inference } = workerData as WorkerContext;

// AgentClient permits one outstanding request on this worker.
function runExternal<Id extends ExternalId>(turn: ExternalTurn<Id>, progress: (update: ExternalUpdate<Id>) => void) {
  return new Promise<ExternalResult<Id>>((resolve, reject) => {
    let invalid: Error | undefined;
    function receive(reply: ExternalReply<Id>) {
      if ("update" in reply) {
        // Drain the response even after a bad update. Releasing this worker
        // early would let the next request consume the previous turn's reply.
        if (invalid) return;
        try { progress(reply.update); }
        catch (error) { invalid = error instanceof Error ? error : new Error(String(error)); }
        return;
      }
      external.off("message", receive);
      if (invalid) reject(invalid);
      else if ("error" in reply) reject(new Error(reply.error));
      else resolve(reply.result);
    }
    external.on("message", receive);
    external.postMessage(turn);
  });
}

const game = new WorkerGame();
const agent = new SearchAgent({
  ...nativeAlgorithms(game, inference && serverNetworks(inference)),
  gtp: { search: (task, progress) => gtpMove(game.sync(task).turn(), task, runExternal<"gtp">, progress) },
  uci: { search: (task, progress) => uciMove(game.sync(task).turn(), task, runExternal<"uci">, progress) },
});

parentPort!.on("message", async (request: SearchRequest) => {
  const reply = await agent.respond(request, progress => {
    parentPort!.postMessage({ root: request.root, progress } satisfies Response);
  });
  parentPort!.postMessage(reply);
});
