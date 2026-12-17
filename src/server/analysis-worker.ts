import { parentPort } from "node:worker_threads";
import { SearchAgent } from "../ai/agent.js";
import type { SearchRequest } from "../ai/protocol.js";
import { prepareGame } from "../games/catalog.js";

// A fresh, server-generated match ID resets the tree on each call. Only
// the immutable inference session survives between reviews.
const agent = new SearchAgent();

// Remote review accepts an untrusted line. Validate it with the normal
// record reader, including actors, automatic moves and chance outcomes.
// No user-provided search can change an online match or reuse its tree.
parentPort!.on("message", async (request: SearchRequest) => {
  const { line, root } = request;
  try {
    const { config, game } = prepareGame(request.config);
    if (!game.synchronize({ nodes: line.map((event, parent) => ({ parent, event })) })
      || !game.isDecision(line.length) || game.actor(line.length) !== root.actor) {
      throw new Error("Choose a playable position for the engine.");
    }
    parentPort!.postMessage(await agent.respond({ ...request, config, line: game.lineTo(line.length) }));
  } catch (error) {
    parentPort!.postMessage({ root, error: (error as Error).message });
  }
});
