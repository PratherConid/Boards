import type { ModelLibrary } from "../ai/model-library.js";
import { createServer } from "node:http";
import type { RandomIndex } from "../core/chance.js";
import { InvalidInput } from "../match/input.js";
import { Accounts } from "./accounts.js";
import { ServerAnalysis } from "./analysis.js";
import { ServerAgents } from "./agents.js";
import { apiHandler } from "./api.js";
import { openDatabase } from "./database.js";
import { HttpError } from "./errors.js";
import { MatchEvents } from "./events.js";
import { EngineRegistry } from "./external-engines/registry.js";
import { json } from "./http.js";
import { ServerInference, type InferenceOptions } from "./inference.js";
import { Matches } from "./matches.js";
import { serveStatic } from "./static.js";

export function createBoardsServer(options: {
  data: string; models?: ModelLibrary; engines?: EngineRegistry; inference?: InferenceOptions;
  secureCookies?: boolean; now?: () => number; random?: RandomIndex;
}) {
  const inference = options.inference && new ServerInference(options.inference);
  const db = openDatabase(options.data);
  const accounts = new Accounts(db);
  const engines = options.engines ?? new EngineRegistry();
  const matches = new Matches(db, options.now, options.random, options.models, engines.catalog);
  const streams = new MatchEvents(accounts, matches);
  const agents = new ServerAgents(matches, engines, inference);
  const analysis = new ServerAnalysis(engines, options.models, inference);
  const api = apiHandler(accounts, matches, streams, analysis, options.secureCookies ?? false);
  const clocks = setInterval(() => {
    try {
      matches.expireClocks();
    } catch (error) {
      console.error(error);
    }
  }, 250);
  clocks.unref();

  const server = createServer(async (request, response) => {
    response.setHeader("X-Content-Type-Options", "nosniff");
    response.setHeader("Referrer-Policy", "same-origin");
    response.setHeader("Content-Security-Policy", "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'");
    try {
      const path = new URL(request.url ?? "/", "http://localhost").pathname;
      if (await api(request, response, path) || await serveStatic(request, response, path)) return;
      throw new HttpError(404, "Not found.");
    } catch (error) {
      if (response.headersSent) { response.end(); return; }
      if (error instanceof InvalidInput) return json(response, { error: error.message }, 400);
      if (error instanceof HttpError) return json(response, { error: error.message }, error.status);
      console.error(error);
      json(response, { error: "The request could not be completed." }, 500);
    }
  });
  if (inference) server.once("listening", () => inference.warmup());
  let stopping: Promise<void> | undefined;
  return {
    server,
    close: () => stopping ??= new Promise<void>((resolve, reject) => {
      clearInterval(clocks);
      agents.close();
      analysis.close();
      streams.close();
      const forceClose = setTimeout(() => server.closeAllConnections(), 5000);
      forceClose.unref();
      server.close(error => {
        clearTimeout(forceClose);
        db.close();
        if (error && (error as NodeJS.ErrnoException).code !== "ERR_SERVER_NOT_RUNNING") reject(error);
        else resolve();
      });
      server.closeIdleConnections();
    }).finally(() => Promise.all([engines.close(), inference?.close()])),
  };
}
