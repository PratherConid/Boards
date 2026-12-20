import type { IncomingMessage, ServerResponse } from "node:http";
import { asObject } from "../match/input.js";
import { HttpError } from "./errors.js";

const maxBody = 2 * 1024 * 1024;

export async function jsonBody(request: IncomingMessage): Promise<Record<string, unknown>> {
  if (!/^application\/json(?:\s*;|$)/i.test(request.headers["content-type"] ?? "")) {
    throw new HttpError(415, "Send an application/json request.");
  }
  if (Number(request.headers["content-length"] ?? 0) > maxBody) throw new HttpError(413, "Request is too large.");
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const received of request.iterator({ destroyOnReturn: false })) {
    const chunk = Buffer.isBuffer(received) ? received : Buffer.from(received);
    size += chunk.length;
    if (size > maxBody) {
      request.resume();
      throw new HttpError(413, "Request is too large.");
    }
    chunks.push(chunk);
  }
  try { return asObject(JSON.parse(Buffer.concat(chunks).toString("utf8"))); }
  catch { throw new HttpError(400, "Invalid JSON request."); }
}

export function json(response: ServerResponse, body: unknown, status = 200): void {
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });
  response.end(JSON.stringify(body));
}

export function requireSameOrigin(request: IncomingMessage): void {
  if (request.headers["sec-fetch-site"] === "cross-site") throw new HttpError(403, "Use this server's own page.");
  const origin = request.headers.origin;
  if (!origin) return;
  try {
    if (new URL(origin).host === request.headers.host) return;
  } catch { /* Invalid origins are rejected below. */ }
  throw new HttpError(403, "Use this server's own page.");
}
