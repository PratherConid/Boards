import type { IncomingMessage, ServerResponse } from "node:http";
import type { Body, Reply } from "../match/operations.js";
import { type Accounts, sessionCookie } from "./accounts.js";
import type { ServerAnalysis } from "./analysis.js";
import { apiRouter } from "./api-router.js";
import { HttpError } from "./errors.js";
import type { MatchEvents } from "./events.js";
import { json } from "./http.js";
import type { Matches } from "./matches.js";

async function serveAnalysis(body: Body<"analysis">, response: ServerResponse, analysis: ServerAnalysis) {
  if (response.destroyed) return;
  const abort = new AbortController();
  response.once("close", () => abort.abort());
  // Delay headers until the first update so setup errors retain their HTTP
  // status. Skip stale intermediate frames when a client falls behind.
  function send(update: Reply<"analysis">) {
    if (!response.headersSent) response.writeHead(200, { "Content-Type": "application/x-ndjson", "Cache-Control": "no-store" });
    response.write(JSON.stringify(update) + "\n");
  }
  try {
    const report = await analysis.search(body, abort.signal, progress => {
      if (!response.destroyed && !response.writableNeedDrain) send({ progress });
    });
    if (response.destroyed) return;
    if (!report) throw new HttpError(503, "Server analysis stopped.");
    const result = { report, serverVersion: analysis.info.version };
    if (body.operation !== "continuous") return json(response, result);
    send(result);
  } catch (error) {
    if (!response.headersSent) throw error;
    if (!response.destroyed) send({ error: (error as Error).message });
  }
  response.end();
}

export function apiHandler(accounts: Accounts, matches: Matches, events: MatchEvents, analysis: ServerAnalysis, secureCookies: boolean) {
  async function signIn(mode: "register" | "login", { name, password }: Body<"login">, request: IncomingMessage, response: ServerResponse) {
    const authenticated = await accounts.authenticate(mode, name, password, request.socket.remoteAddress ?? "local");
    response.setHeader("Set-Cookie", sessionCookie(authenticated.token, secureCookies));
    return { user: { name: authenticated.user.name }, sessionId: authenticated.sessionId };
  }

  return apiRouter(accounts, {
    serverInfo: () => analysis.info,
    analysis: ({ body, response }) => serveAnalysis(body, response, analysis),
    me: ({ user }) => ({ user: user ? { name: user.name } : null }),
    register: ({ body, request, response }) => signIn("register", body, request, response),
    login: ({ body, request, response }) => signIn("login", body, request, response),
    logout: ({ token, response }) => {
      accounts.logout(token);
      if (token) response.setHeader("Set-Cookie", sessionCookie(token, secureCookies, true));
      return { user: null };
    },
    activity: ({ token, response }) => events.subscribe(undefined, token, response),
    archive: ({ query, user }) => matches.directory.archive(user, query.offset),
    directory: ({ user }) => ({ matches: matches.directory.recent(user), user: user ? { name: user.name } : null }),
    create: ({ body, user }) => matches.create(user, body),
    view: ({ id, user }) => matches.view(id, user),
    events: ({ id, query, token, response }) => events.subscribe(id, token, response, query),
    messages: ({ id, query, user }) => matches.earlierChat(id, user, query.through),
    join: ({ id, body, user }) => matches.join(id, user, body.seat),
    leave: ({ id, user }) => matches.leave(id, user),
    cancel: ({ id, user }) => matches.cancel(id, user),
    follow: ({ id, body, user }) => matches.follow(id, user, body.following),
    invite: ({ id, body, user }) => matches.invite(id, user, body.name, body.seat),
    uninvite: ({ id, body, user }) => matches.uninvite(id, user, body.seat),
    accept: ({ id, body, user }) => matches.accept(id, user, body.revision),
    decline: ({ id, body, user }) => matches.decline(id, user, body.revision),
    action: ({ id, body, query, user }) => matches.mutate(id, user, body, query),
    chat: ({ id, body, query, user }) => matches.chat(id, user, body.text, query),
  });
}
