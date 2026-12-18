import { join } from "node:path";
import { loadModels } from "../ai/node-models.js";
import { projectRoot } from "../project-paths.js";
import { createBoardsServer } from "./create.js";
import { discoverEngines } from "./external-engines/discovery.js";

const host = process.env.BOARDS_HOST ?? "127.0.0.1";
const port = Number(process.env.BOARDS_PORT ?? 4173);
const service = createBoardsServer({
  models: loadModels(),
  engines: discoverEngines(),
  data: process.env.BOARDS_DATA ?? join(projectRoot, "data", "boards.sqlite"),
  secureCookies: process.env.BOARDS_SECURE_COOKIES === "1",
});
service.server.listen(port, host, () => {
  const address = service.server.address();
  console.log(`Boards is available at http://${host}:${typeof address === "object" && address ? address.port : port}`);
});
for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, () => { void service.close(); });
