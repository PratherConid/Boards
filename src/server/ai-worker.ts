import { parentPort, workerData } from "node:worker_threads";
import { SearchAgent } from "../ai/agent.js";
import { nativeAlgorithms } from "../ai/native.js";
import type { ExternalId, ExternalResult, ExternalTurn, ExternalUpdate } from "../ai/external.js";
import type { Response, SearchRequest } from "../ai/protocol.js";
import { prepareGame } from "../games/catalog.js";
import { uciMove } from "../games/chess/uci/turn.js";
import { gtpMove } from "../games/go/gtp/turn.js";
import type { ExternalReply, WorkerContext } from "./engine-worker.js";

const { role, external } = workerData as WorkerContext;
const native = nativeAlgorithms();
const live = new SearchAgent(native);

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

/** Validate private reviews before invoking any algorithm. External moves also
 * need the replayed rules position to check the engine's reply before use. */
function replay({ root, config, line }: SearchRequest) {
  const position = prepareGame(config);
  const { game } = position;
  if (!game.synchronize({ nodes: line.map((event, parent) => ({ parent, event })) })
    || !game.isDecision(line.length) || game.actor(line.length) !== root.actor) {
    throw new Error("Choose a playable position for the engine.");
  }
  return { ...position, node: line.length, line: game.lineTo(line.length) };
}

parentPort!.on("message", async (request: SearchRequest) => {
  try {
    if (role === "live" && Object.hasOwn(native, request.settings.algorithm)) {
      parentPort!.postMessage(await live.respond(request));
      return;
    }
    const position = replay(request);
    const agent = new SearchAgent({
      ...native,
      gtp: { search: (task, progress) => gtpMove(position, task, runExternal<"gtp">, progress) },
      uci: { search: (task, progress) => uciMove(position, task, runExternal<"uci">, progress) },
    });
    const reply = await agent.respond({ ...request, config: position.config, line: position.line }, progress => {
      parentPort!.postMessage({ root: request.root, progress } satisfies Response);
    });
    parentPort!.postMessage(reply);
  } catch (error) {
    parentPort!.postMessage({ root: request.root, error: (error as Error).message });
  }
});
