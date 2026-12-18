import { sessionParameter, type ActivityUpdate } from "../match/protocol.js";

const storageKey = "boards.online-session";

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

  private url(path: string): URL {
    const url = new URL(`/api${path}`, location.origin);
    if (this.sessionId) url.searchParams.set(sessionParameter, this.sessionId);
    return url;
  }

  private async fetch(path: string, body?: unknown, signal?: AbortSignal) {
    const response = await fetch(this.url(path), body === undefined ? { cache: "no-store" } : {
      method: "POST", signal, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
    });
    if (!response.ok) {
      const data = await response.json().catch(() => undefined) as { error?: string } | undefined;
      throw new OnlineRequestError(response.status, data?.error ?? "The server could not complete this request.");
    }
    return response;
  }

  async request<T>(path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
    const response = await this.fetch(path, body, signal);
    const type = response.headers.get("Content-Type") ?? "";
    if (!type.startsWith("application/json")) throw new Error("The online server did not respond with match data.");
    return response.json() as Promise<T>;
  }

  async *stream<T>(path: string, body: unknown, signal: AbortSignal): AsyncGenerator<T> {
    const response = await this.fetch(path, body, signal);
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
        for (const line of lines) yield JSON.parse(line) as T;
      }
    } finally {
      await reader.cancel().catch(() => {});
    }
  }

  get signedIn(): boolean { return !!this.sessionId; }

  events(path: string, activity: (update: ActivityUpdate) => void): EventSource {
    const stream = new EventSource(this.url(path));
    stream.addEventListener("activity", event => activity(JSON.parse(event.data) as ActivityUpdate));
    return stream;
  }
}
