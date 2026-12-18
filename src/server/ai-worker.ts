import { parentPort, workerData } from "node:worker_threads";
import { SearchAgent } from "../ai/agent.js";
import { nativeAlgorithms } from "../ai/native.js";
import type { SearchRequest } from "../ai/protocol.js";
import { prepareGame } from "../games/catalog.js";
import { gtpMove, type GtpTurn } from "../games/go/gtp/turn.js";
import type { ExternalReply, WorkerContext } from "./engine-worker.js";

const { role, external } = workerData as WorkerContext;
const native = nativeAlgorithms();
const live = new SearchAgent(native);

// AgentClient permits one outstanding request on this worker.
function play(turn: GtpTurn) {
  return new Promise<string>((resolve, reject) => {
    external.once("message", (reply: ExternalReply) => {
      if ("error" in reply) reject(new Error(reply.error));
      else resolve(reply.move);
    });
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
    if (role === "live" && request.settings.algorithm !== "gtp") {
      parentPort!.postMessage(await live.respond(request));
      return;
    }
    const position = replay(request);
    const agent = new SearchAgent({
      ...native,
      gtp: { search: task => gtpMove(position, task, play) },
    });
    parentPort!.postMessage(await agent.respond({ ...request, config: position.config, line: position.line }));
  } catch (error) {
    parentPort!.postMessage({ root: request.root, error: (error as Error).message });
  }
});
