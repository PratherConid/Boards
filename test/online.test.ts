import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { applyMatchPatch, sessionParameter, type AccountView, type MatchUpdate, type OnlineMatchPatch, type OnlineMatchView, type SignInView } from "../src/match/protocol.js";
import { vertices } from "../src/core/move.js";
import { parseSquare } from "../src/games/chess/position.js";
import { standardGo } from "../src/games/go/config.js";
import { MatchSession } from "../src/match/session.js";
import { createBoardsServer } from "../src/server/create.js";

interface BrowserSession {
  readonly cookie?: string;
  readonly sessionId?: string;
}

test("online Chess and Go survive reconnect, duplicate requests, timed rewinds, and restart", { timeout: 30000 }, async () => {
  const temp = await realpath(tmpdir());
  const work = await mkdtemp(join(temp, "boards-online-test-"));
  const database = join(work, "test.sqlite");
  let now = 100_000;
  async function start() {
    const service = createBoardsServer({ data: database, now: () => now, random: () => 0 });
    service.server.listen(0, "127.0.0.1");
    await once(service.server, "listening");
    return service;
  }
  let service = await start();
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

  async function watch<T>(
    path: string, session: BrowserSession, observe: (next: () => Promise<OnlineMatchView>) => Promise<T>, patches = false, snapshot?: OnlineMatchView,
  ): Promise<T> {
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(5000)]);
    try {
      const cursor = snapshot ? `&after=${snapshot.game.tree.nodes.length}&chat=${snapshot.chatVersion}` : "";
      const address = url(path + "/events" + (patches ? "?tree=patches" + cursor : ""), session);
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
              if (patches && previous) {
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

  const boardMove = (from: string, to: string) => ({ fields: { squares: vertices(parseSquare(from)!, parseSquare(to)!) } });
  try {
    const app = new URL("/build/main.js", root());
    const bundle = await fetch(app, { method: "HEAD", headers: { "Accept-Encoding": "gzip" } });
    assert.equal(bundle.status, 200);
    assert.equal(bundle.headers.get("content-encoding"), "gzip");
    const tag = bundle.headers.get("etag");
    assert.ok(tag);
    assert.equal((await fetch(app, { headers: { "If-None-Match": tag } })).status, 304);
    const host = await authenticate("register", "Robin", "host-example-password");
    const registration = await authenticate("register", "Morgan", "guest-example-password");
    await request("/login", { name: "Morgan", password: "invalid-password" }, {}, 401);
    const guest = await authenticate("login", "Morgan", "guest-example-password");
    const cookies = `${host.cookie}; ${guest.cookie}`;
    const who = async (session: BrowserSession) =>
      (await request<{ user: AccountView | null }>("/me", undefined, session)).data.user?.name;
    assert.equal(await who({ ...host, cookie: cookies }), "Robin");
    assert.equal(await who({ ...guest, cookie: cookies }), "Morgan");
    assert.equal(await who({ cookie: cookies }), undefined);
    assert.equal(await who({ sessionId: host.sessionId }), undefined);
    assert.equal(await who({ sessionId: host.sessionId, cookie: host.cookie.split("=")[0] + "=" + guest.cookie.split("=")[1] }), undefined);
    await request("/logout", {}, { ...registration, cookie: `${registration.cookie}; ${cookies}` });
    assert.equal(await who(registration), undefined);
    assert.equal(await who({ ...guest, cookie: cookies }), "Morgan");
    const { data: created } = await request<OnlineMatchView>("/matches", {
      title: "Evening Chess", config: { game: "chess" }, seat: 0, listed: false,
      clock: { initialMs: 10_000, incrementMs: 1_000 },
    }, host, 201);
    assert.equal(created.game.clock?.running, null);
    const match = `/matches/${created.id}`;
    await request(match, undefined, guest, 404);
    await request(match + "/invite", { name: "Morgan", seat: 1 }, host);
    const { data: joined } = await request<OnlineMatchView>(match + "/join", { seat: 1 }, guest);
    assert.equal(joined.mode, "playing");
    assert.deepEqual(joined.game.clock?.running, { seat: 0, since: now });
    const send = (session: BrowserSession, id: string, revision: number, action: unknown, status: number | readonly number[] = 200) =>
      request<MatchUpdate>(match + "/action", { requestId: id, revision, action }, session, status);
    const first = { kind: "play", decision: boardMove("e2", "e4") };
    now += 1_500;
    await send(guest, "out-of-turn", joined.revision, first, 403);
    const requests = ["first", "competing"];
    const competing = await Promise.all(requests.map(id => send(host, id, joined.revision, first, [200, 409])));
    assert.deepEqual(competing.map(result => result.status).sort(), [200, 409]);
    const winner = competing.findIndex(result => result.status === 200);
    const white = competing[winner].data;
    assert.deepEqual(white.match.game.clock?.remainingMs, [9_500, 10_000]);
    const { data: duplicate } = await send(host, requests[winner], joined.revision, first);
    assert.equal(duplicate.match.game.head, white.match.game.head);
    assert.equal(duplicate.match.game.tree.nodes.length, 1);
    now += 2_000;
    const { data: black } = await send(guest, "reply", white.match.revision, { kind: "play", decision: boardMove("e7", "e5") });
    const rewind = { kind: "rewind", target: white.match.game.head };
    const { data: proposed } = await send(host, "first-rewind", black.match.revision, rewind);
    const { data: withdrawn } = await send(host, "withdraw-rewind", proposed.match.revision, { kind: "vote", accept: false });
    assert.equal(withdrawn.match.rewind, null);
    assert.deepEqual(withdrawn.match.game.clock?.running, { seat: 0, since: now });
    const { data: vote } = await send(host, "rewind", withdrawn.match.revision, rewind);
    assert.equal(vote.match.rewind?.target, white.match.game.head);
    assert.equal(vote.match.game.clock?.running, null);
    now += 30_000;
    const { data: rewound } = await send(guest, "vote", vote.match.revision, { kind: "vote", accept: true });
    assert.deepEqual(rewound.match.game.clock?.remainingMs, [9_500, 9_000]);
    assert.deepEqual(rewound.match.game.clock?.running, { seat: 1, since: now });
    const { data: variation } = await send(guest, "new-reply", rewound.match.revision, { kind: "play", decision: boardMove("c7", "c5") });
    assert.deepEqual(variation.match.game.tree.nodes.map(node => node.parent), [0, 1, 1]);
    await watch(match, host, async next => {
      const restored = await next();
      assert.equal(restored.game.head, variation.match.game.head);
      assert.equal(restored.viewerSeat, 0);
    });
    await service.close();
    const legacy = new DatabaseSync(database);
    try {
      const row = legacy.prepare("SELECT data FROM matches WHERE id = ?").get(created.id) as { data: string };
      const { nodeCount: _count, ...room } = JSON.parse(row.data);
      legacy.prepare("UPDATE matches SET data = ? WHERE id = ?").run(JSON.stringify({ ...room, snapshot: variation.match.game }), created.id);
      legacy.prepare("DELETE FROM match_nodes WHERE match_id = ?").run(created.id);
      legacy.prepare("DELETE FROM match_definitions WHERE match_id = ?").run(created.id);
    } finally { legacy.close(); }
    service = await start();
    const { data: afterRestart } = await request<OnlineMatchView>(match, undefined, guest);
    assert.deepEqual(afterRestart.game, variation.match.game);
    assert.equal(afterRestart.viewerSeat, 1, "the session survived the restart");
    const finished = await watch(match, host, async next => {
      assert.equal((await next()).game.clock?.running?.seat, 0);
      now += 9_500;
      return next();
    }, true);
    assert.equal(finished.mode, "finished");
    assert.deepEqual(finished.game.tree.nodes.at(-1)?.event, { kind: "timeout", actor: 0 });
    assert.equal(finished.game.clock?.running, null);
    const { data: settled } = await request<OnlineMatchView>(match, undefined, guest);
    assert.deepEqual(settled.game, finished.game);
    const migrated = new DatabaseSync(database, { readOnly: true });
    try {
      const count = migrated.prepare("SELECT COUNT(*) AS nodes FROM match_nodes WHERE match_id = ?").get(created.id) as { nodes: number };
      assert.equal(count.nodes, finished.game.tree.nodes.length, "the inline history migrated with all branches intact");
    } finally { migrated.close(); }

    const size = 37;
    const { data: goRoom } = await request<OnlineMatchView>("/matches", {
      title: "Large board Go", config: { game: "go", rules: standardGo(size) }, seat: null, listed: true,
    }, host, 201);
    const goPath = `/matches/${goRoom.id}`;
    assert.equal(goRoom.viewerSeat, null);
    await request(goPath + "/invite", { name: "Morgan", seat: 1 }, host);
    const { data: publicView } = await request<OnlineMatchView>(goPath);
    assert.equal(publicView.seats[1].reserved, true);
    assert.equal(publicView.seats[1].invited, null);
    await request(goPath + "/uninvite", { seat: 1 }, guest, 403);
    await request(goPath + "/uninvite", { seat: 1 }, host);
    await request(goPath + "/join", { seat: 0 }, host);
    const { data: openSeat } = await request<OnlineMatchView>(goPath + "/leave", {}, host);
    assert.equal(openSeat.seats[0].user, null);
    await request(goPath + "/join", { seat: 0 }, host);
    let { data: go } = await request<OnlineMatchView>(goPath + "/join", { seat: 1 }, guest);
    assert.ok(JSON.stringify(go).length > 64 * 1024);
    const replica = new MatchSession(go.game.config, go.game.title, go.game);
    await watch(goPath, guest, async next =>
      watch(goPath, host, async nextPatch => {
        assert.deepEqual((await next()).game, go.game);
        assert.deepEqual((await nextPatch()).game, go.game);
        const { data: chatUpdate } = await request<OnlineMatchPatch>(goPath + "/chat?tree=patches&after=0&chat=0", { text: "Ready to play" }, host);
        assert.equal(chatUpdate.kind, "tree-patch");
        assert.equal(chatUpdate.game.nodes.length, 0);
        assert.equal(chatUpdate.chat?.[0]?.text, "Ready to play");
        assert.equal((await next()).chat[0]?.text, "Ready to play");
        assert.equal((await nextPatch()).chat[0]?.text, "Ready to play");
        const finish = size * size + 2;
        const turns = [[host, [0, finish]], [guest, [finish]], [host, [finish]]] as const;
        for (const [index, [session, decision]] of turns.entries()) {
          const query = `?tree=patches&after=${go.game.tree.nodes.length}&chat=${go.chatVersion}`;
          const { data: { match: delta } } = await request<MatchUpdate<OnlineMatchPatch>>(goPath + "/action" + query, {
            revision: go.revision, requestId: `go-${index}`, action: { kind: "play", decision },
          }, session);
          assert.equal(delta.kind, "tree-patch");
          assert.equal(delta.game.nodes.length, 1);
          assert.ok(JSON.stringify(delta).length < 2_000);
          assert.ok(replica.synchronizeAfter(delta.game, delta.game.start, delta.game.nodes));
          go = applyMatchPatch(go, delta);
          assert.deepEqual(replica.snapshot(), go.game);
          assert.equal((await next()).game.head, go.game.head, "large snapshots arrive over the same SSE connection");
          const patched = await nextPatch();
          assert.deepEqual(patched.game, go.game);
          assert.equal(patched.chat[0]?.text, "Ready to play");
        }
      }, true, go));
    assert.equal(go.mode, "finished");
    assert.equal(go.game.tree.nodes.length, 3);
    const persisted = new DatabaseSync(database, { readOnly: true });
    try {
      const saved = persisted.prepare(`
        SELECT length(matches.data) AS roomBytes, length(match_definitions.config) AS definitionBytes
        FROM matches JOIN match_definitions ON match_definitions.match_id = matches.id WHERE matches.id = ?
      `).get(goRoom.id) as { roomBytes: number; definitionBytes: number };
      assert.ok(saved.roomBytes < 2_000 && saved.definitionBytes > 64 * 1024);
    } finally { persisted.close(); }

    const { data: consent } = await request<OnlineMatchView>("/matches", {
      title: "Draw agreement", config: { game: "chess" }, seat: 0, listed: true,
    }, host, 201);
    const agreement = `/matches/${consent.id}`;
    const { data: opponents } = await request<OnlineMatchView>(agreement + "/join", { seat: 1 }, guest);
    const offer = (session: BrowserSession, id: string, action: unknown, status = 200) => request<MatchUpdate>(agreement + "/action", {
      revision: opponents.revision, requestId: id, action,
    }, session, status);
    const { data: pending } = await offer(host, "propose", { kind: "offer-draw" });
    assert.equal(pending.match.draw?.offeredBy, "Robin");
    assert.equal(pending.match.revision, opponents.revision, "a draw offer leaves the active draft revision alone");
    await offer(host, "self-answer", { kind: "answer-draw", accept: true }, 403);
    const { data: completed } = await offer(guest, "accept", { kind: "answer-draw", accept: true });
    assert.equal(completed.match.mode, "finished");
    assert.equal(completed.match.draw, null);
    assert.deepEqual(completed.match.game.tree.nodes[0].event, { kind: "draw" });

    const { data: waiting } = await request<OnlineMatchView>("/matches", {
      title: "Waiting room", config: { game: "chess" }, seat: 0, listed: false,
    }, host, 201);
    const waitingPath = `/matches/${waiting.id}`;
    await request(waitingPath + "/invite", { name: "Morgan", seat: 1 }, host);
    await request(waitingPath + "/cancel", {}, guest, 403);
    await request(waitingPath + "/cancel", {}, host);
    const { data: closed } = await request<OnlineMatchView>(waitingPath, undefined, guest);
    assert.equal(closed.mode, "cancelled");
    assert.equal(closed.seats[1].invited, null);
    await request(waitingPath + "/join", { seat: 1 }, guest, 409);

    const third = await authenticate("register", "Casey", "third-example-password");
    const rules = standardGo(3);
    const { data: multi } = await request<OnlineMatchView>("/matches", {
      title: "Three seats", seat: 0, listed: true, randomizeSeats: true,
      config: { game: "go", rules: {
        ...rules, seats: [...rules.seats, "Third"], turns: [...rules.turns, { player: 2, stones: [1] }], komi: [0, 0, 0],
      } },
    }, host, 201);
    const multiplayer = `/matches/${multi.id}`;
    assert.deepEqual(multi.seats.map(slot => slot.label), ["Player 1", "Player 2", "Player 3"]);
    await request(multiplayer + "/join", { seat: 1 }, guest);
    const { data: ready } = await request<OnlineMatchView>(multiplayer + "/join", { seat: 2 }, third);
    assert.deepEqual(ready.seats.map(slot => slot.user), ["Morgan", "Casey", "Robin"]);
    const { data: retried } = await request<OnlineMatchView>(multiplayer + "/join", { seat: 2 }, third);
    assert.equal(retried.viewerSeat, 1);
    assert.equal(retried.revision, ready.revision);
    const submit = (session: BrowserSession, id: string, revision: number, action: unknown, status = 200) =>
      request<MatchUpdate>(multiplayer + "/action", { requestId: id, revision, action }, session, status);
    const { data: placement } = await submit(guest, "stone", ready.revision, { kind: "play", decision: [0, 11] });
    const { data: proposedRewind } = await submit(guest, "propose", placement.match.revision, { kind: "rewind", target: 0 });
    const decision = { kind: "vote", accept: true, proposal: proposedRewind.match.rewind!.proposal };
    const approvals = await Promise.all([host, third].map((session, index) =>
      submit(session, `agree-${index}`, proposedRewind.match.revision, decision)));
    const completedVote = approvals.map(({ data }) => data.match).find(match => !match.rewind);
    assert.equal(completedVote?.game.head, 0);
    assert.equal(completedVote?.game.tree.nodes.length, 1);
    await submit(host, "stale-approval", proposedRewind.match.revision, decision, 409);
  } finally {
    await service.close();
    const resolved = await realpath(work);
    if (resolved.startsWith(temp + sep + "boards-online-test-")) await rm(resolved, { recursive: true, force: true });
  }
});
