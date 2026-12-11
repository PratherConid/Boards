import type { ServerResponse } from "node:http";
import type { OnlineMatchPatch, OnlineMatchView } from "../match/protocol.js";
import type { Accounts } from "./accounts.js";
import type { Matches } from "./matches.js";

interface Subscriber {
  readonly token: string | undefined;
  readonly response: ServerResponse;
  readonly patches: boolean;
  blocked: boolean;
  pending: boolean;
  knownNodes?: number;
  knownChat?: number;
}

export class MatchEvents {
  private readonly streams = new Map<string, Set<Subscriber>>();
  private readonly timer: ReturnType<typeof setInterval>;

  constructor(private readonly accounts: Accounts, private readonly matches: Matches) {
    this.timer = setInterval(() => {
      for (const subscribers of this.streams.values()) {
        for (const subscriber of subscribers) {
          if (subscriber.token && !this.accounts.lookup(subscriber.token)) subscriber.response.end();
          else if (!subscriber.blocked && !subscriber.response.writableEnded) this.write(subscriber, ": keep-alive\n\n");
        }
      }
    }, 20_000);
    this.timer.unref();
  }

  subscribe(id: string, token: string | undefined, response: ServerResponse, patches = false, after?: number, chatVersion?: number): void {
    const user = this.accounts.lookup(token);
    const view = patches && after !== undefined ? this.matches.viewer(id)(user, after, chatVersion) : this.matches.view(id, user);
    response.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-store",
      "Connection": "keep-alive",
      "X-Accel-Buffering": "no",
    });
    const subscriber: Subscriber = { token, response, patches, blocked: false, pending: false };
    if (!this.streams.has(id)) this.streams.set(id, new Set());
    const subscribers = this.streams.get(id)!;
    subscribers.add(subscriber);
    response.on("close", () => {
      subscribers.delete(subscriber);
      if (!subscribers.size) this.streams.delete(id);
    });
    response.on("drain", () => {
      subscriber.blocked = false;
      if (subscriber.pending) this.send(id, subscriber);
    });
    this.writeView(subscriber, view);
  }

  publish(id: string): void {
    const subscribers = this.streams.get(id);
    if (!subscribers?.size) return;
    const view = this.matches.viewer(id);
    for (const subscriber of subscribers) this.send(id, subscriber, view);
  }

  private write(subscriber: Subscriber, payload: string): void {
    subscriber.blocked = !subscriber.response.write(payload);
  }

  private writeView(subscriber: Subscriber, view: OnlineMatchView | OnlineMatchPatch): void {
    this.write(subscriber, `data: ${JSON.stringify(view)}\n\n`);
    subscriber.knownNodes = "kind" in view ? view.game.start + view.game.nodes.length : view.game.tree.nodes.length;
    subscriber.knownChat = view.chatVersion;
  }

  private send(id: string, subscriber: Subscriber, viewFor?: ReturnType<Matches["viewer"]>): void {
    const { token, response } = subscriber;
    if (response.writableEnded) return;
    if (subscriber.blocked) {
      // The next event can include everything added since the last write.
      subscriber.pending = true;
      return;
    }
    subscriber.pending = false;
    try {
      const user = this.accounts.lookup(token);
      if (token && !user) { response.end(); return; }
      const viewer = viewFor ?? this.matches.viewer(id);
      const view = viewer(user, subscriber.patches ? subscriber.knownNodes : undefined, subscriber.knownChat);
      this.writeView(subscriber, view);
    } catch {
      response.end();
    }
  }

  close(): void {
    clearInterval(this.timer);
    for (const subscribers of this.streams.values()) for (const { response } of subscribers) response.end();
    this.streams.clear();
  }
}
