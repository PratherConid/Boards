import { apiPrefix, operations, routes, streams, type Body, type Operation, type ParametersFor, type Reply, type Stream } from "../match/operations.js";
import { sessionParameter } from "../match/protocol.js";

const storageKey = "boards.online-session";

type Listeners<T> = { [Event in keyof T]: (data: T[Event]) => void };

export class OnlineRequestError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

/** An online connection keeps using the session it was opened with. */
export class OnlineClient {
  private constructor(private readonly sessionId?: string) {}

  static restore(): OnlineClient {
    let sessionId: string | undefined;
    try { sessionId = sessionStorage.getItem(storageKey) ?? undefined; }
    catch { /* Storage can be unavailable in the browser. */ }
    return new OnlineClient(sessionId);
  }

  static select(sessionId?: string): OnlineClient {
    try {
      if (sessionId) sessionStorage.setItem(storageKey, sessionId);
      else sessionStorage.removeItem(storageKey);
    } catch { /* The current page can still use the session. */ }
    return new OnlineClient(sessionId);
  }

  private url(path: string, { id, query }: { id?: string; query?: object }): URL {
    if (id !== undefined) path = path.replace(":id", encodeURIComponent(id));
    const url = new URL(apiPrefix + path, location.origin);
    if (query) {
      for (const [key, value] of Object.entries(query)) {
        if (value !== undefined) url.searchParams.set(key, String(value));
      }
    }
    if (this.sessionId) url.searchParams.set(sessionParameter, this.sessionId);
    return url;
  }

  private async fetch(route: { path: string; method: "GET" | "POST" },
    input: { id?: string; query?: object; body?: object }, signal?: AbortSignal) {
    const { method } = route;
    const response = await fetch(this.url(route.path, input), method === "GET" ? { method, signal, cache: "no-store" } : {
      method, signal, headers: { "Content-Type": "application/json" }, body: JSON.stringify(input.body ?? {}),
    });
    if (!response.ok) {
      const data = await response.json().catch(() => undefined) as { error?: string } | undefined;
      throw new OnlineRequestError(response.status, data?.error ?? "The server could not complete this request.");
    }
    return response;
  }

  async request<K extends Operation>(name: K, input: ParametersFor<NoInfer<K>>, signal?: AbortSignal): Promise<Reply<K>> {
    const response = await this.fetch(operations[name], input, signal);
    if (!response.headers.get("Content-Type")?.startsWith("application/json")) {
      throw new Error("The online server did not respond with match data.");
    }
    return response.json();
  }

  async *analyze(body: Body<"analysis">, signal: AbortSignal): AsyncGenerator<Reply<"analysis">> {
    const response = await this.fetch(routes.analysis, { body }, signal);
    if (body.operation !== "continuous" && response.headers.get("Content-Type")?.startsWith("application/json")) {
      yield await response.json();
      return;
    }
    if (!response.body || !response.headers.get("Content-Type")?.startsWith("application/x-ndjson")) {
      throw new Error("Expected a stream of analysis results.");
    }
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    let partial = "";
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        const lines = (partial + value).split("\n");
        partial = lines.pop()!;
        for (const line of lines) yield JSON.parse(line);
      }
    } finally {
      await reader.cancel().catch(() => {});
    }
  }

  get signedIn(): boolean { return !!this.sessionId; }

  events<K extends Stream>(name: K, input: ParametersFor<NoInfer<K>>, listeners: Listeners<Reply<NoInfer<K>>>,
    resync?: () => void): EventSource {
    const stream = new EventSource(this.url(streams[name].path, input));
    for (const channel in listeners) {
      stream.addEventListener(channel, event => {
        if (!(event instanceof MessageEvent)) return;
        try { listeners[channel](JSON.parse(event.data)); }
        catch (error) {
          if (!resync) throw error;
          resync();
        }
      });
    }
    return stream;
  }
}
