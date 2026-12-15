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

  async request<T>(path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
    const response = await fetch(this.url(path), body === undefined ? { cache: "no-store" } : {
      method: "POST", signal, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
    });
    const type = response.headers.get("Content-Type") ?? "";
    if (!type.startsWith("application/json")) throw new Error("The online server did not respond with match data.");
    const data = await response.json() as T & { error?: string };
    if (!response.ok) throw new OnlineRequestError(response.status, data.error ?? "The server could not complete this request.");
    return data;
  }

  get signedIn(): boolean { return !!this.sessionId; }

  events(path: string, activity: (update: ActivityUpdate) => void): EventSource {
    const stream = new EventSource(this.url(path));
    stream.addEventListener("activity", event => activity(JSON.parse(event.data) as ActivityUpdate));
    return stream;
  }
}
