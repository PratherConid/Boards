import assert from "node:assert/strict";
import test from "node:test";
import { areaScoring, standardGo } from "../src/games/go/config.js";
import type { ArchivePage, ChatMessage, MatchDirectory, OnlineMatchView } from "../src/match/protocol.js";
import { players } from "./server-fixture.js";

test("reservations, moves and resignations belong to seats, rewind votes belong to accounts", async t => {
  const { host, guest, authenticate, request, actions } = await players(t);
  const other = await authenticate("register", "Casey", "another-password");
  const plan = {
    title: "Partners", listed: true, randomizeSeats: true,
    seats: ["host", { invite: "Morgan" }, "host", { invite: "MORGAN" }],
    config: { game: "go", rules: {
      ...standardGo(3), seatCount: 4, komi: [0, 0, 0, 0],
      scoring: [areaScoring([true, false, true, false]), areaScoring([false, true, false, true])],
      turns: [0, 1, 2, 3].map(player => ({ player, stones: [player % 2 + 1] })),
    } },
  };
  const { data: waiting } = await request<OnlineMatchView>("/matches", plan, host, 201);
  const path = "/matches/" + waiting.id;
  const { data: publicView } = await request<OnlineMatchView>(path);
  assert.deepEqual(publicView.seats.filter(slot => slot.reserved).map(slot => slot.invited), [null, null]);
  await request(path + "/join", { seat: 1 }, other, 409);
  const original = { revision: waiting.revision };
  const { data: open } = await request<OnlineMatchView>(path + "/decline", original, guest);
  assert.deepEqual(open.actions.join, [1, 3]);
  await request(path + "/accept", original, guest, 409);
  for (const seat of [1, 3]) await request(path + "/invite", { name: "Morgan", seat }, host);
  await request(path + "/accept", original, guest, 409);
  // A delayed click to join one open seat cannot accept a later group of invitations.
  await request(path + "/join", { seat: 1 }, guest, 409);
  const { data: invitation } = await request<OnlineMatchView>(path, undefined, guest);
  assert.deepEqual(invitation.actions.join, []);
  assert.deepEqual(invitation.actions.invitation, [1, 3]);
  assert.equal(invitation.request, "invitation");
  const { data: ready } = await request<OnlineMatchView>(path + "/accept", { revision: invitation.revision }, guest);
  assert.deepEqual(ready.viewerSeats, [0, 2]);
  assert.deepEqual(ready.seats.map(slot => slot.user), ["Morgan", "Robin", "Morgan", "Robin"]);

  const submit = actions(path);
  const play = (point: number) => ({ kind: "play", decision: [point, 11] });
  await submit(host, "too-early", ready.revision, { kind: "rewind" }, 400);
  let current = ready;
  for (const [point, actor] of [guest, host, guest, host].entries()) {
    current = (await submit(actor, "play-" + point, current.revision, play(point))).data.match;
  }
  const { data: proposal } = await submit(guest, "undo", current.revision, { kind: "rewind" });
  assert.equal(proposal.match.previousMoveTarget, 2);
  assert.deepEqual(proposal.match.rewind, {
    target: 2, requestedBy: "Morgan", waitingFor: ["Robin"], proposal: proposal.match.revision,
  });
  const { data: accepted } = await submit(host, "vote", proposal.match.revision,
    { kind: "vote", accept: true, proposal: proposal.match.revision });
  assert.equal(accepted.match.game.head, 2);
  const { data: branch } = await submit(guest, "alternative", accepted.match.revision, play(5));
  assert.equal(branch.match.game.tree.nodes.filter(node => node.parent === 2).length, 2);
  await submit(host, "wrong-seat", branch.match.revision, { kind: "resign", seat: 0 }, 403);
  await submit(host, "ambiguous", branch.match.revision, { kind: "resign" }, 400);
  const { data: resigned } = await submit(host, "resign", branch.match.revision, { kind: "resign", seat: 1 });
  assert.deepEqual(resigned.match.actions.resign, [3]);
  assert.equal(resigned.match.yourTurn, true);
  await submit(host, "continue", resigned.match.revision, play(6));
});

test("the account archive and paged chat survive restart, with access checked on every read", { timeout: 25_000 }, async t => {
  const { host, guest, request, actions, restart, now, advance } = await players(t);
  const options = { title: "Review", config: { game: "chess" }, seats: ["host", "host"], listed: true };
  const create = async (listed: boolean) => {
    advance(1);
    const { data } = await request<OnlineMatchView>("/matches", { ...options, listed }, host, 201);
    return "/matches/" + data.id;
  };
  const finish = (path: string) => actions(path)(host, "end", 0, { kind: "resign", seat: 1 });
  const archive = async (offset = 0) => (await request<ArchivePage>("/archive?offset=" + offset, undefined, guest)).data;
  await request("/archive", undefined, undefined, 401);
  const path = await create(true);
  const initial = (await request<OnlineMatchView>(path, undefined, host)).data;
  await request(path + "/follow", { following: true }, guest);
  assert.equal((await request<OnlineMatchView>(path, undefined, host)).data.sequence, initial.sequence);
  assert.deepEqual((await archive()).matches, []);
  const first = now();
  for (let i = 1; i <= 103; i++) {
    await request(path + "/chat", { text: "Note " + i }, host);
    if (i % 6 === 0) advance(10_001);
  }
  await finish(path);
  const privateRoom = await create(false);
  await finish(privateRoom);
  await request(privateRoom + "/follow", { following: true }, guest, 404);
  await request(privateRoom + "/chat?through=1", undefined, guest, 404);
  await request(privateRoom, undefined, guest, 404);
  const playing = await create(true);
  for (let i = 0; i < 100; i++) await finish(await create(true));
  await restart();

  const { data: recent } = await request<MatchDirectory>("/matches", undefined, guest);
  assert.deepEqual(recent.matches.map(card => "/matches/" + card.id), [playing]);
  const { data: last } = await request<ArchivePage>("/archive?offset=100", undefined, host);
  assert.equal(last.matches.length, 2);
  assert.equal(last.more, false);
  assert.ok((await request<ArchivePage>("/archive", undefined, host)).data.more);
  assert.deepEqual((await archive()).matches.map(card => "/matches/" + card.id), [path]);
  const { data: record } = await request<OnlineMatchView>(path, undefined, guest);
  assert.equal(record.mode, "finished");
  assert.equal(record.chat.length, 50);
  let messages = record.chat;
  while (messages.length < record.chatVersion) {
    const { data } = await request<ChatMessage[]>(path + "/chat?through=" + (record.chatVersion - messages.length), undefined, guest);
    assert.ok(data.length);
    messages = [...data, ...messages];
  }
  assert.equal(messages[0].time, first);
  assert.deepEqual(messages.map(message => message.text), Array.from({ length: 103 }, (_, i) => "Note " + (i + 1)));
  await request(path + "/follow", { following: false }, guest);
  assert.deepEqual((await archive()).matches, []);
});
