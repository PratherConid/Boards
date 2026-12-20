import type { IncomingMessage, ServerResponse } from "node:http";
import { URLPattern } from "node:url";
import { apiPrefix, operations, routes, type Decoded, type Operation, type Reply } from "../match/operations.js";
import { sessionParameter, validMatchId } from "../match/protocol.js";
import { type Accounts, sessionToken, type User } from "./accounts.js";
import { HttpError } from "./errors.js";
import { json, jsonBody, requireSameOrigin } from "./http.js";

interface Context {
  readonly request: IncomingMessage;
  readonly response: ServerResponse;
  readonly token?: string;
  readonly user?: User;
}

type Action = keyof typeof routes;
type Calls = {
  [K in Action]: Context & Decoded<K> & (typeof routes[K]["access"] extends "account" ? { user: User } : {});
};
type Result<K extends Action> = K extends Operation ? Reply<K> : void;
type Handlers = { [K in Action]: (call: Calls[K]) => Result<K> | Promise<Result<K>> };

const patterns = (Object.keys(routes) as Action[]).map(name => ({
  name, pattern: new URLPattern({ pathname: apiPrefix + routes[name].path }),
}));

function resolve(pathname: string, method: string | undefined) {
  let known = false;
  for (const { name, pattern } of patterns) {
    const result = pattern.exec({ pathname });
    if (!result) continue;
    const { id } = result.pathname.groups;
    if (id !== undefined && !validMatchId.test(id)) throw new HttpError(404, "Unknown match.");
    if (routes[name].method === method) return { name, id };
    known = true;
  }
  if (known) throw new HttpError(405, "Unsupported method for this operation.");
  throw new HttpError(404, "Unknown API endpoint.");
}

export function apiRouter(accounts: Accounts, handlers: Handlers) {
  async function dispatch<K extends Action>(name: K, id: string | undefined, query: URLSearchParams, context: Context) {
    const route = routes[name];
    if (!context.user && route.access === "account") throw new HttpError(401, "Log in to continue.");
    if (!context.user && route.access === "account-or-local") {
      const peer = context.request.socket.remoteAddress;
      if (peer !== "127.0.0.1" && peer !== "::1" && peer !== "::ffff:127.0.0.1") {
        throw new HttpError(401, "Sign in to use server analysis from another device.");
      }
    }
    const fields = route.method === "POST" ? await jsonBody(context.request) : {};
    // The path match, account check and both readers belong to this same key.
    const call = { ...context, id, body: route.body?.(fields), query: route.query?.(query) } as Calls[K];
    const result = await handlers[name](call);
    if (Object.hasOwn(operations, name)) json(context.response, result, route.response.status);
  }

  return async (request: IncomingMessage, response: ServerResponse, pathname: string): Promise<boolean> => {
    if (!pathname.startsWith(apiPrefix + "/")) return false;
    if (request.method === "POST") requireSameOrigin(request);
    const { name, id } = resolve(pathname, request.method);
    const query = new URL(request.url!, "http://localhost").searchParams;
    const token = sessionToken(request.headers.cookie, query.get(sessionParameter));
    const user = accounts.lookup(token);
    await dispatch(name, id, query, { request, response, token, user });
    return true;
  };
}
