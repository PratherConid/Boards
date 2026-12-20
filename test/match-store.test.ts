import assert from "node:assert/strict";
import test from "node:test";
import { openDatabase } from "../src/server/database.js";
import { Matches } from "../src/server/matches.js";

test("a failed match commit discards the move and receipt, and retries publish only once", t => {
  const db = openDatabase(":memory:");
  t.after(() => db.close());
  const matches = new Matches(db, () => 1000);
  const host = { key: "one", name: "One" };
  const start = matches.create(host, {
    title: "Retry", config: { game: "othello" }, listed: true, seats: ["host", "host"],
  });
  const published: number[] = [];
  matches.onCommit(room => {
    assert.ok(!db.isTransaction);
    published.push(room.sequence);
  });
  const request = { requestId: "move", revision: start.revision, action: { kind: "play", decision: [19, 64] } } as const;

  // The receipt references the missing account. Defer that check until COMMIT
  // so both the database write and the cached game have already advanced.
  db.exec("PRAGMA defer_foreign_keys = ON");
  assert.throws(() => matches.mutate(start.id, host, request), /FOREIGN KEY/);
  assert.ok(!db.isTransaction);
  assert.deepEqual(matches.view(start.id, host), start);
  assert.deepEqual(published, []);
  assert.equal(db.prepare("SELECT 1 FROM match_nodes").get(), undefined);
  assert.equal(db.prepare("SELECT 1 FROM match_requests").get(), undefined);

  db.prepare("INSERT INTO accounts VALUES (?, ?, X'00', X'00')").run(host.key, host.name);
  const move = matches.mutate(start.id, host, request);
  assert.equal(move.node, 1);
  const retry = { ...request, action: { decision: request.action.decision, kind: "play" } } as const;
  assert.deepEqual(matches.mutate(start.id, host, retry), move);
  assert.throws(() => matches.mutate(start.id, host, { ...request, action: { kind: "resign", seat: 0 } }), /different data/);
  assert.deepEqual(published, [start.sequence + 1]);
  assert.deepEqual(new Matches(db, () => 1000).mutate(start.id, host, request), move);
});
