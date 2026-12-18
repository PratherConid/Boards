import type { IncomingMessage, ServerResponse } from "node:http";
import type { RemoteUpdate } from "../ai/remote.js";
import { sessionParameter, validMatchId, type MatchCursor, type SignInView } from "../match/protocol.js";
import { type Accounts, sessionCookie, sessionToken } from "./accounts.js";
import { HttpError, nonnegativeInteger } from "./errors.js";
import type { ServerAnalysis } from "./analysis.js";
import type { MatchEvents } from "./events.js";
import { json, jsonBody, requireSameOrigin } from "./http.js";
import type { Matches } from "./matches.js";

function cursor(query: URLSearchParams, key: string): number | undefined {
  const value = query.get(key);
  if (value === null) return undefined;
  if (!/^\d+$/.test(value)) throw new HttpError(400, `Invalid ${key} cursor.`);
  return nonnegativeInteger(Number(value), `${key} cursor`);
}

function matchCursor(query: URLSearchParams): MatchCursor | undefined {
  const after = cursor(query, "after");
  return after === undefined ? undefined : { after, chatVersion: cursor(query, "chat") };
}

async function serveAnalysis(request: IncomingMessage, response: ServerResponse, analysis: ServerAnalysis) {
  const abort = new AbortController();
  response.once("close", () => abort.abort());
  const body = await jsonBody(request);
  // Delay headers until the first update so setup errors retain their HTTP
  // status. Skip stale intermediate frames when a client falls behind.
  function send(update: RemoteUpdate) {
    if (!response.headersSent) response.writeHead(200, { "Content-Type": "application/x-ndjson", "Cache-Control": "no-store" });
    response.write(JSON.stringify(update) + "\n");
  }
  try {
    const report = await analysis.search(body, abort.signal, progress => {
      if (!response.destroyed && !response.writableNeedDrain) send({ progress });
    });
    if (response.destroyed) return;
    if (!report) throw new HttpError(503, "Server analysis stopped.");
    const result = { report, info: analysis.info };
    if (body.operation !== "continuous") return json(response, result);
    send(result);
  } catch (error) {
    if (!response.headersSent) throw error;
    if (!response.destroyed) send({ error: (error as Error).message });
  }
  response.end();
}

export function apiHandler(accounts: Accounts, matches: Matches, events: MatchEvents, analysis: ServerAnalysis, secureCookies: boolean) {
  return async (request: IncomingMessage, response: ServerResponse, pathname: string): Promise<boolean> => {
    if (!pathname.startsWith("/api/")) return false;
    const get = request.method === "GET";
    const post = request.method === "POST";
    const query = new URL(request.url!, "http://localhost").searchParams;
    const token = sessionToken(request.headers.cookie, query.get(sessionParameter));
    const user = accounts.lookup(token);
    if (post) requireSameOrigin(request);
    if (pathname === "/api/ai" && get) {
      json(response, analysis.info);
      return true;
    }
    if (pathname === "/api/ai" && post) {
      const peer = request.socket.remoteAddress;
      if (!user && peer !== "127.0.0.1" && peer !== "::1" && peer !== "::ffff:127.0.0.1") {
        throw new HttpError(401, "Sign in to use server analysis from another device.");
      }
      await serveAnalysis(request, response, analysis);
      return true;
    }
    if (pathname === "/api/me" && get) {
      json(response, { user: user ? { name: user.name } : null });
      return true;
    }
    if ((pathname === "/api/register" || pathname === "/api/login") && post) {
      const { name, password } = await jsonBody(request);
      const mode = pathname === "/api/register" ? "register" : "login";
      const authenticated = await accounts.authenticate(mode, name, password, request.socket.remoteAddress ?? "local");
      response.setHeader("Set-Cookie", sessionCookie(authenticated.token, secureCookies));
      const view: SignInView = { user: { name: authenticated.user.name }, sessionId: authenticated.sessionId };
      json(response, view, mode === "register" ? 201 : 200);
      return true;
    }
    if (pathname === "/api/logout" && post) {
      accounts.logout(token);
      if (token) response.setHeader("Set-Cookie", sessionCookie(token, secureCookies, true));
      json(response, { user: null });
      return true;
    }
    if (pathname === "/api/activity" && get) {
      events.subscribe(undefined, token, response);
      return true;
    }
    if (pathname === "/api/archive" && get) {
      if (!user) throw new HttpError(401, "Log in to view your archive.");
      json(response, matches.directory.archive(user, cursor(query, "offset") ?? 0));
      return true;
    }
    if (pathname === "/api/matches" && get) {
      json(response, { matches: matches.directory.recent(user), user: user ? { name: user.name } : null });
      return true;
    }
    if (pathname === "/api/matches" && post && user) {
      json(response, matches.create(user, await jsonBody(request)), 201);
      return true;
    }
    const match = /^\/api\/matches\/([a-f0-9]+)(?:\/(events|join|leave|cancel|invite|uninvite|accept|decline|action|chat|follow))?$/.exec(pathname);
    if (match && !validMatchId.test(match[1])) throw new HttpError(404, "Unknown match.");
    if (match && get) {
      const [, id, action] = match;
      if (action === "events") {
        events.subscribe(id, token, response, matchCursor(query));
      }
      else if (action === "chat") {
        const through = cursor(query, "through");
        if (through === undefined) throw new HttpError(400, "Supply a chat cursor.");
        json(response, matches.earlierChat(id, user, through));
      }
      else if (!action) json(response, matches.view(id, user));
      else throw new HttpError(405, "Use POST for this match action.");
      return true;
    }
    if (post && !user) throw new HttpError(401, "Log in to continue.");
    if (match && post && user) {
      const [, id, action] = match;
      const body = await jsonBody(request);
      let result: unknown;
      switch (action) {
        case "join":
          result = matches.join(id, user, nonnegativeInteger(body.seat, "seat"));
          break;
        case "leave": result = matches.leave(id, user); break;
        case "cancel": result = matches.cancel(id, user); break;
        case "follow": result = matches.follow(id, user, body.following); break;
        case "invite": result = matches.invite(id, user, body.name, nonnegativeInteger(body.seat, "seat")); break;
        case "uninvite":
          result = matches.uninvite(id, user, nonnegativeInteger(body.seat, "seat"));
          break;
        case "accept":
          result = matches.join(id, user, { revision: nonnegativeInteger(body.revision, "invitation revision") });
          break;
        case "decline":
          result = matches.decline(id, user, nonnegativeInteger(body.revision, "invitation revision"));
          break;
        case "action": result = matches.mutate(id, user, body, matchCursor(query)); break;
        case "chat": result = matches.chat(id, user, body.text, matchCursor(query)); break;
        default: throw new HttpError(405, "Unknown match action.");
      }
      json(response, result);
      return true;
    }
    throw new HttpError(404, "Unknown API endpoint.");
  };
}
