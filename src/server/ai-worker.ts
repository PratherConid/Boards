import { parentPort } from "node:worker_threads";
import { nativeAgent } from "../ai/native.js";
import type { SearchRequest } from "../ai/protocol.js";

const agent = nativeAgent();
parentPort!.on("message", async (request: SearchRequest) => parentPort!.postMessage(await agent.respond(request)));
