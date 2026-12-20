import type { ServerResponse } from "node:http";
import type { LiveEvents } from "../match/operations.js";
import type { ActivityChange, MatchCursor } from "../match/protocol.js";
import type { Accounts } from "./accounts.js";
import { HttpError } from "./errors.js";
import { activityCard } from "./match-directory.js";
import type { Matches } from "./matches.js";
import type { Room } from "./room.js";
import { roomView } from "./room-view.js";

interface Subscriber {
  readonly token?: string;
  readonly account?: string;
  readonly id?: string;
  readonly response: ServerResponse;
  blocked: boolean;
  readonly pending: Map<string, ActivityChange>;
  needsView: boolean;
  cursor?: MatchCursor;
}

/** One stream per tab carries account notices and, optionally, the open match. */
export class MatchEvents {
  private readonly streams = new Set<Subscriber>();
  private readonly timer: ReturnType<typeof setInterval>;

  constructor(private readonly accounts: Accounts, private readonly matches: Matches) {
    matches.onCommit((room, audience) => this.publish(room, audience));
    matches.onFollow = (key, update) => {
      for (const sub of this.streams) {
        if (sub.account !== key) continue;
        sub.pending.set(update.id, update);
        this.deliver(sub);
      }
    };
    this.timer = setInterval(() => {
      for (const subscriber of this.streams) {
        if (subscriber.token && !this.accounts.lookup(subscriber.token)) subscriber.response.end();
        else if (!subscriber.blocked && !subscriber.response.writableEnded) this.write(subscriber, ": keep-alive\n\n");
      }
    }, 20_000);
    this.timer.unref();
  }

  subscribe(id: string | undefined, token: string | undefined, response: ServerResponse, cursor?: MatchCursor): void {
    const user = this.accounts.lookup(token);
    if (!user && (!id || token)) throw new HttpError(401, "Log in to continue.");
    const view = id ? this.matches.stream(id, user, cursor) : undefined;
    response.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-store",
      "Connection": "keep-alive",
      "X-Accel-Buffering": "no",
    });
    const subscriber: Subscriber = {
      id, token, account: user?.key, response, blocked: false, pending: new Map(), needsView: false,
    };
    this.streams.add(subscriber);
    response.on("close", () => this.streams.delete(subscriber));
    response.on("drain", () => {
      subscriber.blocked = false;
      this.deliver(subscriber);
    });
    if (view) this.writeView(subscriber, view);
    if (user) this.emit(subscriber, "activity", { active: this.matches.directory.active(user) });
  }

  private publish(room: Room, audience: ReadonlySet<string>): void {
    for (const sub of this.streams) {
      const interested = sub.account && audience.has(sub.account);
      if (sub.id !== room.id && !interested) continue;
      if (sub.id === room.id) sub.needsView = true;
      this.deliver(sub, room, Boolean(interested));
    }
  }

  private deliver(sub: Subscriber, room?: Room, interested = false): void {
    if (sub.response.writableEnded) return;
    try {
      const user = this.accounts.lookup(sub.token);
      if (sub.token && !user) { sub.response.end(); return; }
      // A slow tab needs only the latest notice for each game. Include endings and
      // removed invitations, which would be absent from a fresh active-games list.
      if (room && interested && user) {
        sub.pending.set(room.id, { id: room.id, match: activityCard(room, user) });
      }
      for (const [id, change] of sub.pending) {
        if (sub.blocked) return;
        sub.pending.delete(id);
        this.emit(sub, "activity", change);
      }
      if (sub.needsView && sub.id && !sub.blocked) {
        sub.needsView = false;
        const view = room?.id === sub.id ? roomView(room, user, sub.cursor) : this.matches.stream(sub.id, user, sub.cursor);
        this.writeView(sub, view);
      }
    } catch {
      sub.response.end();
    }
  }

  private emit<K extends keyof LiveEvents>(sub: Subscriber, event: K, payload: LiveEvents[K]): void {
    const label = event === "message" ? "" : `event: ${event}\n`;
    this.write(sub, `${label}data: ${JSON.stringify(payload)}\n\n`);
  }

  private write(sub: Subscriber, payload: string): void {
    sub.blocked = !sub.response.write(payload);
  }

  private writeView(sub: Subscriber, view: LiveEvents["message"]): void {
    this.emit(sub, "message", view);
    sub.cursor = {
      after: "kind" in view ? view.game.start + view.game.nodes.length : view.game.tree.nodes.length,
      chat: view.chatVersion,
    };
  }

  close(): void {
    clearInterval(this.timer);
    for (const { response } of this.streams) response.end();
    this.streams.clear();
  }
}
