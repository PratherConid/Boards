import type { Response, SearchRequest } from "../ai/protocol.js";

// Register the listener synchronously. The browser can deliver the first
// request while the rules module is still awaiting WebAssembly startup.
const ready = import("../ai/agent.js").then(({ SearchAgent }) => new SearchAgent());
self.onmessage = async ({ data }: MessageEvent<SearchRequest>) => {
  let reply: Response;
  try {
    reply = (await ready).respond(data);
  } catch (error) {
    reply = { root: data.root, error: (error as Error).message };
  }
  self.postMessage(reply);
};
