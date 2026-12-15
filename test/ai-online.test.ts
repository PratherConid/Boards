import assert from "node:assert/strict";
import test from "node:test";
import { ServerAgents } from "../src/server/agents.js";
import { openDatabase } from "../src/server/database.js";
import { Matches } from "../src/server/matches.js";

test("online AI seats are server controlled and resume after a restart", { timeout: 15_000 }, async t => {
  const db = openDatabase(":memory:");
  t.after(() => db.close());
  const host = { key: "alpha", name: "Alpha" };
  const engine = { model: "neural", visits: 16 };
  const setup = { config: { game: "othello" }, title: "Analysis", listed: true, seats: [{ engine }, "open"] };
  const original = new Matches(db);
  assert.throws(() => original.create(host, { ...setup, seats: [{ engine: { ...engine, visits: 513 } }, "host"] }), /budget/);
  const room = original.create(host, setup);
  assert.equal(room.mode, "waiting");
  assert.throws(() => original.join(room.id, host, 0), /unavailable/);
  original.join(room.id, host, 1);
  assert.throws(() => original.mutate(room.id, host, {
    revision: 1, requestId: "not-ai", action: { kind: "play", decision: [19, 64] },
  }), /another player's turn/);
  const matches = new Matches(db);
  const request = matches.engineRequest(room.id)!;
  assert.deepEqual(request.settings, engine);
  const moved = new Promise<void>(resolve => {
    matches.onCommit(current => { if (current.session.head > 0) resolve(); });
  });
  const agents = new ServerAgents(matches);
  try {
    await moved;
    const view = matches.view(room.id, host);
    assert.deepEqual(view.viewerSeats, [1]);
    assert.equal(view.seats[0].user, null);
    assert.deepEqual(view.seats[0].engine, engine);
    assert.equal(view.game.head, 1);
    assert.throws(() => matches.playEngine(request.root, { fields: {} }), /turn has changed/);
    assert.equal(matches.view(room.id).game.head, 1);
  } finally {
    agents.close();
  }
});
