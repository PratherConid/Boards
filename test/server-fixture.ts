import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import type { TestContext } from "node:test";
import {
  applyMatchPatch, sessionParameter, type MatchUpdate, type OnlineMatchPatch, type OnlineMatchView, type SignInView,
} from "../src/match/protocol.js";
import { createBoardsServer } from "../src/server/create.js";

export interface BrowserSession {
  readonly cookie?: string;
  readonly sessionId?: string;
}

export async function serverFixture(context: TestContext, models?: ReadonlyMap<string, object>) {
  const temp = await realpath(tmpdir());
  const work = await mkdtemp(join(temp, "boards-online-test-"));
  const database = join(work, "test.sqlite");
  let now = 100_000;
  let service = createService();
  context.after(async () => {
    try { await service.close(); }
    finally {
      const resolved = await realpath(work);
      if (resolved.startsWith(temp + sep + "boards-online-test-")) await rm(resolved, { recursive: true, force: true });
    }
  });

  function createService() {
    return createBoardsServer({ data: database, models, now: () => now, random: () => 0 });
  }

  async function listen() {
    service.server.listen(0, "127.0.0.1");
    await once(service.server, "listening");
  }
  await listen();

  async function restart() {
    await service.close();
    service = createService();
    await listen();
  }

  const root = () => `http://127.0.0.1:${(service.server.address() as AddressInfo).port}/api`;

  function url(path: string, session: BrowserSession): URL {
    const address = new URL(root() + path);
    if (session.sessionId) address.searchParams.set(sessionParameter, session.sessionId);
    return address;
  }

  async function request<T>(path: string, body?: unknown, session: BrowserSession = {}, status: number | readonly number[] = 200) {
    const headers = { cookie: session.cookie ?? "", connection: "close" };
    const response = await fetch(url(path, session), body === undefined ? { headers } : {
      method: "POST", headers: { ...headers, "Content-Type": "application/json" }, body: JSON.stringify(body),
    });
    const data = await response.json() as T;
    const allowed = typeof status === "number" ? [status] : status;
    assert.ok(allowed.includes(response.status), JSON.stringify(data));
    return { data, status: response.status, cookie: response.headers.get("set-cookie")?.split(";")[0] ?? "" };
  }

  async function authenticate(mode: "register" | "login", name: string, password: string) {
    const { data, cookie } = await request<SignInView>(`/${mode}`, { name, password }, {}, mode === "register" ? 201 : 200);
    return { cookie, sessionId: data.sessionId };
  }

  function actions(path: string) {
    return (session: BrowserSession, id: string, revision: number, action: unknown, status: number | readonly number[] = 200) =>
      request<MatchUpdate>(path + "/action", { requestId: id, revision, action }, session, status);
  }

  async function watch<T>(
    path: string, session: BrowserSession, observe: (next: () => Promise<OnlineMatchView>) => Promise<T>, snapshot?: OnlineMatchView,
  ): Promise<T> {
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(5000)]);
    try {
      const query = snapshot ? `?after=${snapshot.game.tree.nodes.length}&chat=${snapshot.chatVersion}` : "";
      const address = url(path + "/events" + query, session);
      const response = await fetch(address, { headers: { cookie: session.cookie ?? "" }, signal });
      assert.equal(response.status, 200);
      const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
      let buffer = "";
      let previous = snapshot;
      return await observe(async () => {
        while (true) {
          const boundary = buffer.indexOf("\n\n");
          if (boundary !== -1) {
            const message = buffer.slice(0, boundary);
            buffer = buffer.slice(boundary + 2);
            if (message.startsWith("data: ")) {
              const view = JSON.parse(message.slice(6)) as OnlineMatchView | OnlineMatchPatch;
              if (previous) {
                assert.ok("kind" in view && view.kind === "tree-patch");
                assert.equal("config" in view.game, false);
                assert.equal(view.chat !== undefined, view.chatVersion !== previous.chatVersion);
                previous = applyMatchPatch(previous, view);
              } else {
                assert.ok(!("kind" in view));
                previous = view;
              }
              return previous;
            }
          } else {
            const entry = await reader.read();
            assert.equal(entry.done, false, "the event stream stays open");
            buffer += entry.value;
          }
        }
      });
    } finally { controller.abort(); }
  }

  return {
    request, authenticate, actions, watch, database, root, restart,
    now: () => now,
    advance(ms: number) { now += ms; },
  };
}

export async function players(t: TestContext) {
  const server = await serverFixture(t);
  const host = await server.authenticate("register", "Robin", "host-example-password");
  const guest = await server.authenticate("register", "Morgan", "guest-example-password");
  return { ...server, host, guest };
}
