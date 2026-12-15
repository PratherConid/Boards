import { parentPort } from "node:worker_threads";
import { SearchAgent } from "../ai/agent.js";
import type { SearchRequest } from "../ai/protocol.js";
import { prepareGame } from "../games/catalog.js";

// Remote review accepts an untrusted line. Validate it with the normal
// record reader, including actors, automatic moves and chance outcomes.
// No user-provided search can change an online match or reuse its tree.
parentPort!.on("message", (request: SearchRequest) => {
  const { line, root } = request;
  try {
    const { config, game } = prepareGame(request.config);
    if (!game.synchronize({ nodes: line.map((event, parent) => ({ parent, event })) })
      || !game.isDecision(line.length) || game.actor(line.length) !== root.actor) {
      throw new Error("Choose a playable position for the engine.");
    }
    parentPort!.postMessage(new SearchAgent().respond({ ...request, config, line: game.lineTo(line.length) }));
  } catch (error) {
    parentPort!.postMessage({ root, error: (error as Error).message });
  }
});
