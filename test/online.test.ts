import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test, { type TestContext } from "node:test";
import { applyMatchPatch, type AccountView, type MatchUpdate, type OnlineMatchPatch, type OnlineMatchView } from "../src/match/protocol.js";
import { vertices } from "../src/core/move.js";
import { parseSquare } from "../src/games/chess/position.js";
import { chessDefaults } from "../src/games/chess/rules.js";
import { areaScoring, standardGo } from "../src/games/go/config.js";
import { MatchSession } from "../src/match/session.js";
import { players, serverFixture, type BrowserSession } from "./server-fixture.js";

const boardMove = (from: string, to: string) => ({ fields: { squares: vertices(parseSquare(from)!, parseSquare(to)!) } });

async function timedChess(t: TestContext) {
  const server = await players(t);
  const { request, host, guest, now } = server;
  const { data: created } = await request<OnlineMatchView>("/matches", {
    title: "Evening Chess", config: { game: "chess" }, seats: ["host", "open"], listed: false,
    clock: { initialMs: 10_000, incrementMs: 1_000 },
  }, host, 201);
  assert.match(created.id, /^[0-9a-f]{16}$/);
  assert.equal(created.game.clock?.running, null);
  const match = `/matches/${created.id}`;
  await request(match, undefined, guest, 404);
  const { data: reserved } = await request<OnlineMatchView>(match + "/invite", { name: "Morgan", seat: 1 }, host);
  const { data: joined } = await request<OnlineMatchView>(match + "/accept", { revision: reserved.revision }, guest);
  assert.equal(joined.mode, "playing");
  assert.deepEqual(joined.game.clock?.running, { seat: 0, since: now() });
  const first = { kind: "play", decision: boardMove("e2", "e4") };
  return { ...server, created, match, joined, first, send: server.actions(match) };
}

async function opening(t: TestContext) {
  const game = await timedChess(t);
  const { host, guest, joined, send, advance, first } = game;
  advance(1_500);
  const { data: white } = await send(host, "first", joined.revision, first);
  advance(2_000);
  const { data: black } = await send(guest, "reply", white.match.revision, { kind: "play", decision: boardMove("e7", "e5") });
  const rewind = { kind: "rewind", target: white.match.game.head };
  return { ...game, white, black, rewind };
}

test("the browser bundle supports compression and cache validation", { timeout: 15_000 }, async t => {
  const { root } = await serverFixture(t);
  const app = new URL("/build/main.js", root());
  const bundle = await fetch(app, { method: "HEAD", headers: { "Accept-Encoding": "gzip" } });
  assert.equal(bundle.status, 200);
  assert.equal(bundle.headers.get("content-encoding"), "gzip");
  const tag = bundle.headers.get("etag");
  assert.ok(tag);
  assert.equal((await fetch(app, { headers: { "If-None-Match": tag } })).status, 304);
});

test("public chess move files match the engine defaults", async t => {
  const { root } = await serverFixture(t);
  for (const [name, program] of Object.entries(chessDefaults().programs)) {
    const response = await fetch(new URL(`/chess_moves/${name}.dl`, root()));
    assert.equal(response.status, 200, name);
    assert.match(response.headers.get("content-type") ?? "", /^text\/plain/);
    assert.equal((await response.text()).replaceAll("\r\n", "\n"), program, name);
  }
});

test("two signed-in accounts in one browser keep separate session selections", { timeout: 15_000 }, async t => {
  const { request, authenticate } = await serverFixture(t);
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
});

test("match routes reject wrong methods and malformed inputs before editing the room", async t => {
  const { match, host, request, send, first, joined } = await timedChess(t);
  await request(match + "/action", undefined, host, 405);
  await request(match + "/action", {}, undefined, 401);
  await request(match + "/unknown", {}, host, 404);
  await request(match + "/chat", undefined, host, 400);
  await request(match + "/chat?after=1.2", { text: "Invalid cursor" }, host, 400);
  await request(match + "/follow", { following: "false" }, host, 400);
  await send(host, "move", joined.revision, { kind: "play", decision: [Number.MAX_SAFE_INTEGER + 1] }, 400);
  assert.equal((await request<OnlineMatchView>(match, undefined, host)).data.sequence, joined.sequence);
  assert.equal((await send(host, "move", joined.revision, first)).data.node, 1);
});

test("competing Chess moves commit once and replay the winning request", { timeout: 15_000 }, async t => {
  const { host, guest, send, joined, first, advance } = await timedChess(t);
  advance(1_500);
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
});

test("rewind votes pause the Chess clock and resume it on withdrawal or approval", { timeout: 15_000 }, async t => {
  const { host, guest, send, black, white, rewind, advance, now } = await opening(t);
  const { data: proposed } = await send(host, "first-rewind", black.match.revision, rewind);
  await send(host, "unbound-vote", proposed.match.revision, { kind: "vote", accept: false }, 400);
  const { data: withdrawn } = await send(host, "withdraw-rewind", proposed.match.revision, {
    kind: "vote", accept: false, proposal: proposed.match.rewind!.proposal,
  });
  assert.equal(withdrawn.match.rewind, null);
  assert.deepEqual(withdrawn.match.game.clock?.running, { seat: 0, since: now() });
  const { data: vote } = await send(host, "rewind", withdrawn.match.revision, rewind);
  assert.equal(vote.match.rewind?.target, white.match.game.head);
  assert.equal(vote.match.game.clock?.running, null);
  assert.equal(vote.match.actions.withdrawRewind, true);
  assert.equal(vote.match.yourTurn, false);
  assert.deepEqual(vote.match.actions.resign, []);
  assert.equal(vote.match.actions.rewind, false);
  advance(30_000);
  const { data: rewound } = await send(guest, "vote", vote.match.revision, {
    kind: "vote", accept: true, proposal: vote.match.rewind!.proposal,
  });
  assert.deepEqual(rewound.match.game.clock?.remainingMs, [9_500, 9_000]);
  assert.deepEqual(rewound.match.game.clock?.running, { seat: 1, since: now() });
});

test("reconnecting players recover both branches and their seats after a restart", { timeout: 15_000 }, async t => {
  const { host, guest, send, black, rewind, match, created, request, watch, database, restart } = await opening(t);
  const { data: vote } = await send(host, "rewind", black.match.revision, rewind);
  const { data: rewound } = await send(guest, "vote", vote.match.revision, {
    kind: "vote", accept: true, proposal: vote.match.rewind!.proposal,
  });
  const { data: variation } = await send(guest, "new-reply", rewound.match.revision, {
    kind: "play", decision: boardMove("c7", "c5"),
  });
  assert.deepEqual(variation.match.game.tree.nodes.map(node => node.parent), [0, 1, 1]);
  await watch(match, host, async next => {
    const restored = await next();
    assert.equal(restored.game.head, variation.match.game.head);
    assert.deepEqual(restored.viewerSeats, [0]);
  });
  await restart();
  const { data: afterRestart } = await request<OnlineMatchView>(match, undefined, guest);
  assert.deepEqual(afterRestart.game, variation.match.game);
  assert.deepEqual(afterRestart.viewerSeats, [1], "the session survived the restart");
  const restarted = new DatabaseSync(database, { readOnly: true });
  try {
    const count = restarted.prepare("SELECT COUNT(*) AS nodes FROM match_nodes WHERE match_id = ?").get(created.id) as { nodes: number };
    assert.equal(count.nodes, afterRestart.game.tree.nodes.length, "normalized history keeps every branch across a restart");
  } finally { restarted.close(); }
});

test("a running clock expires after restart and publishes the committed timeout", { timeout: 15_000 }, async t => {
  const { match, host, guest, advance, restart, request, watch } = await opening(t);
  await restart();
  const finished = await watch(match, host, async next => {
    assert.equal((await next()).game.clock?.running?.seat, 0);
    advance(9_500);
    return next();
  });
  assert.equal(finished.mode, "finished");
  assert.deepEqual(finished.game.tree.nodes.at(-1)?.event, { kind: "timeout", actor: 0 });
  assert.equal(finished.game.clock?.running, null);
  const { data: settled } = await request<OnlineMatchView>(match, undefined, guest);
  assert.deepEqual(settled.game, finished.game);
});

test("large Go rooms reconnect with incremental moves and chat on both streams", { timeout: 15_000 }, async t => {
  const { database, host, guest, request, watch } = await players(t);
  const size = 65;
  const { data: goRoom } = await request<OnlineMatchView>("/matches", {
    title: "Large board Go", config: { game: "go", rules: standardGo(size) }, seats: ["open", "open"], listed: true,
  }, host, 201);
  const goPath = `/matches/${goRoom.id}`;
  assert.deepEqual(goRoom.viewerSeats, []);
  await request(goPath + "/invite", { name: "Morgan", seat: 1 }, host);
  const { data: publicView } = await request<OnlineMatchView>(goPath);
  assert.equal(publicView.seats[1].reserved, true);
  assert.equal(publicView.seats[1].invited, null);
  assert.deepEqual(publicView.actions.signInToJoin, [0]);
  assert.deepEqual(publicView.actions.join, []);
  assert.deepEqual(publicView.actions.invite, []);
  assert.equal(publicView.actions.chat, false);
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
      const { data: chatUpdate } = await request<OnlineMatchPatch>(goPath + "/chat?after=0&chat=0", { text: "Ready to play" }, host);
      assert.equal(chatUpdate.kind, "tree-patch");
      assert.equal(chatUpdate.game.nodes.length, 0);
      assert.equal(chatUpdate.chat?.[0]?.text, "Ready to play");
      assert.equal((await next()).chat[0]?.text, "Ready to play");
      assert.equal((await nextPatch()).chat[0]?.text, "Ready to play");
      const finish = size * size + 2;
      const turns = [[host, [0, finish]], [guest, [finish]], [host, [finish]]] as const;
      for (const [index, [session, decision]] of turns.entries()) {
        const query = `?after=${go.game.tree.nodes.length}&chat=${go.chatVersion}`;
        const { data: { match: delta } } = await request<MatchUpdate<OnlineMatchPatch>>(goPath + "/action" + query, {
          revision: go.revision, requestId: `go-${index}`, action: { kind: "play", decision },
        }, session);
        assert.equal(delta.kind, "tree-patch");
        assert.equal(delta.game.nodes.length, 1);
        assert.ok(JSON.stringify(delta).length < 2_000);
        assert.ok(replica.synchronizeAfter(delta.game, delta.game.start, delta.game.nodes));
        go = applyMatchPatch(go, delta);
        assert.deepEqual(replica.snapshot(), go.game);
        const guestView = await next();
        const patched = await nextPatch();
        assert.equal(guestView.game.head, go.game.head, "an initial snapshot is followed by patches on the same connection");
        assert.equal(guestView.yourTurn, index === 0);
        assert.equal(patched.yourTurn, index === 1);
        assert.deepEqual(guestView.actions.resign, go.mode === "playing" ? [1] : []);
        assert.deepEqual(patched.actions.resign, go.mode === "playing" ? [0] : []);
        assert.deepEqual(go.actions, (session === host ? patched : guestView).actions);
        assert.deepEqual(patched.game, go.game);
        assert.equal(patched.chat[0]?.text, "Ready to play");
      }
    }, go));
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
});

test("a draw offer leaves the current revision playable until an opponent accepts", { timeout: 15_000 }, async t => {
  const { host, guest, request } = await players(t);
  const { data: consent } = await request<OnlineMatchView>("/matches", {
    title: "Draw agreement", config: { game: "chess" }, seats: ["host", "open"], listed: true,
  }, host, 201);
  const agreement = `/matches/${consent.id}`;
  const { data: opponents } = await request<OnlineMatchView>(agreement + "/join", { seat: 1 }, guest);
  const offer = (session: BrowserSession, id: string, action: unknown, status = 200) => request<MatchUpdate>(agreement + "/action", {
    revision: opponents.revision, requestId: id, action,
  }, session, status);
  const { data: pending } = await offer(host, "propose", { kind: "offer-draw" });
  assert.deepEqual((await offer(host, "propose", { kind: "offer-draw" })).data, pending);
  assert.equal(pending.match.draw?.offeredBy, "Robin");
  assert.equal(pending.match.actions.withdrawDraw, true);
  assert.equal(pending.match.actions.offerDraw, false);
  const { data: responding } = await request<OnlineMatchView>(agreement, undefined, guest);
  assert.equal(responding.request, "draw");
  assert.equal(responding.actions.withdrawDraw, false);
  assert.equal(pending.match.revision, opponents.revision, "a draw offer leaves the active draft revision alone");
  const original = { kind: "answer-draw", accept: true, proposal: pending.match.draw?.proposal };
  await offer(host, "self-answer", original, 403);
  await offer(host, "withdraw", { kind: "cancel-draw", proposal: original.proposal });
  const { data: replacement } = await offer(host, "again", { kind: "offer-draw" });
  await offer(guest, "late", original, 409);
  const { data: completed } = await offer(guest, "accept", { ...original, proposal: replacement.match.draw?.proposal });
  assert.equal(completed.match.mode, "finished");
  assert.equal(completed.match.draw, null);
  assert.equal(completed.match.actions.vary, true);
  assert.deepEqual(completed.match.game.tree.nodes[0].event, { kind: "draw" });
});

test("only the host can cancel a waiting room and release pending invitations", { timeout: 15_000 }, async t => {
  const { host, guest, request } = await players(t);
  const { data: waiting } = await request<OnlineMatchView>("/matches", {
    title: "Waiting room", config: { game: "chess" }, seats: ["host", "open"], listed: false,
  }, host, 201);
  const waitingPath = `/matches/${waiting.id}`;
  await request(waitingPath + "/invite", { name: "Morgan", seat: 1 }, host);
  await request(waitingPath + "/cancel", {}, guest, 403);
  await request(waitingPath + "/cancel", {}, host);
  const { data: closed } = await request<OnlineMatchView>(waitingPath, undefined, guest);
  assert.equal(closed.mode, "cancelled");
  assert.equal(closed.seats[1].invited, null);
  await request(waitingPath + "/join", { seat: 1 }, guest, 409);
});

test("a three-seat Go vote applies concurrent approvals only once", { timeout: 15_000 }, async t => {
  const { host, guest, authenticate, request, actions } = await players(t);
  const third = await authenticate("register", "Casey", "third-example-password");
  const rules = standardGo(3);
  const { data: multi } = await request<OnlineMatchView>("/matches", {
    title: "Three seats", seats: ["host", "open", "open"], listed: true, randomizeSeats: true,
    config: { game: "go", rules: {
      ...rules, seatCount: 3, scoring: [areaScoring([true, false, false]), areaScoring([false, true, false])],
      turns: [...rules.turns, { player: 2, stones: [1] }], komi: [0, 0, 0],
    } },
  }, host, 201);
  const multiplayer = `/matches/${multi.id}`;
  assert.deepEqual(multi.seats.map(slot => slot.label), ["Player 1", "Player 2", "Player 3"]);
  await request(multiplayer + "/join", { seat: 1 }, guest);
  const { data: ready } = await request<OnlineMatchView>(multiplayer + "/join", { seat: 2 }, third);
  assert.deepEqual(ready.seats.map(slot => slot.user), ["Morgan", "Casey", "Robin"]);
  assert.deepEqual(ready.seats.map(slot => slot.label), ["Seat 1", "Seat 2", "Seat 3"]);
  const { data: retried } = await request<OnlineMatchView>(multiplayer + "/join", { seat: 2 }, third);
  assert.deepEqual(retried.viewerSeats, [1]);
  assert.equal(retried.revision, ready.revision);
  const submit = actions(multiplayer);
  const { data: placement } = await submit(guest, "stone", ready.revision, { kind: "play", decision: [0, 11] });
  const { data: proposedRewind } = await submit(guest, "propose", placement.match.revision, { kind: "rewind", target: 0 });
  const decision = { kind: "vote", accept: true, proposal: proposedRewind.match.rewind!.proposal };
  const approvals = await Promise.all([host, third].map((session, index) =>
    submit(session, `agree-${index}`, proposedRewind.match.revision, decision)));
  const completedVote = approvals.map(({ data }) => data.match).find(match => !match.rewind);
  assert.equal(completedVote?.game.head, 0);
  assert.equal(completedVote?.game.tree.nodes.length, 1);
  await submit(host, "stale-approval", proposedRewind.match.revision, decision, 409);
});
