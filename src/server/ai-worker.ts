import { parentPort } from "node:worker_threads";
import { SearchAgent } from "../ai/agent.js";
import type { SearchRequest } from "../ai/protocol.js";

const agent = new SearchAgent();
parentPort!.on("message", async (request: SearchRequest) => parentPort!.postMessage(await agent.respond(request)));
