import type { IncomingMessage, ServerResponse } from "node:http";
import { sessionParameter, type MatchCursor, type SignInView } from "../match/protocol.js";
import { accountKey, type Accounts, sessionCookie, sessionToken } from "./accounts.js";
import { HttpError, nonnegativeInteger } from "./errors.js";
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

export function apiHandler(accounts: Accounts, matches: Matches, events: MatchEvents, secureCookies: boolean) {
  return async (request: IncomingMessage, response: ServerResponse, pathname: string): Promise<boolean> => {
    if (!pathname.startsWith("/api/")) return false;
    const get = request.method === "GET";
    const post = request.method === "POST";
    const query = new URL(request.url!, "http://localhost").searchParams;
    const token = sessionToken(request.headers.cookie, query.get(sessionParameter));
    const user = accounts.lookup(token);
    if (post) requireSameOrigin(request);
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
    if (pathname === "/api/matches" && get) {
      json(response, { matches: matches.listing(user), user: user ? { name: user.name } : null });
      return true;
    }
    if (pathname === "/api/matches" && post && user) {
      json(response, matches.create(user, await jsonBody(request)), 201);
      return true;
    }
    const match = /^\/api\/matches\/([a-f0-9]{14})(?:\/(events|join|leave|cancel|invite|uninvite|decline|action|chat))?$/.exec(pathname);
    if (match && get) {
      const [, id, action] = match;
      if (action === "events") {
        events.subscribe(id, token, response, matchCursor(query));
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
        case "invite": {
          const target = accounts.find(accountKey(body.name));
          if (!target) throw new HttpError(404, "Unknown account.");
          result = matches.invite(id, user, target, nonnegativeInteger(body.seat, "seat"));
          break;
        }
        case "uninvite":
          result = matches.uninvite(id, user, nonnegativeInteger(body.seat, "seat"));
          break;
        case "decline": result = matches.decline(id, user); break;
        case "action": result = matches.mutate(id, user, body, matchCursor(query)); break;
        case "chat": result = matches.chat(id, user, body.text, matchCursor(query)); break;
        default: throw new HttpError(405, "Unknown match action.");
      }
      events.publish(id);
      json(response, result);
      return true;
    }
    throw new HttpError(404, "Unknown API endpoint.");
  };
}
