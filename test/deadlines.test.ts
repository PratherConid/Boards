import assert from "node:assert/strict";
import test from "node:test";
import { openDatabase } from "../src/server/database.js";
import { Matches } from "../src/server/matches.js";

test("a failed clock check is retried without blocking other expirations", context => {
  const db = openDatabase(":memory:");
  context.after(() => db.close());
  const log = context.mock.method(console, "error", () => {});
  let now = 0;
  const matches = new Matches(db, () => now);
  function timedGame(initialMs: number) {
    const game = matches.create({ key: "one", name: "One" }, {
      config: { game: "chess" }, title: "Timed", listed: true, seats: ["host", "open"], clock: { initialMs, incrementMs: 0 },
    });
    return matches.join(game.id, { key: "two", name: "Two" }, 1).id;
  }
  const first = timedGame(1000), broken = timedGame(2000), last = timedGame(3000);
  const version = matches.view(broken).game.rulesVersion;
  const update = db.prepare("UPDATE matches SET data = json_set(data, '$.snapshot.rulesVersion', ?) WHERE id = ?");
  update.run(0, broken);
  now = 4000;
  assert.deepEqual(matches.expireClocks(), [first, last]);
  assert.deepEqual(matches.expireClocks(), []);
  assert.equal(log.mock.callCount(), 1);
  update.run(version, broken);
  now += 30_000;
  assert.deepEqual(matches.expireClocks(), [broken]);
});

test("a late engine fallback records only the timeout, even after restoring a full room", context => {
  const db = openDatabase(":memory:");
  context.after(() => db.close());
  let now = 100;
  const host = { name: "One", key: "one" };
  const engine = { algorithm: "random" } as const;
  const room = new Matches(db, () => now).create(host, {
    config: { game: "chess" }, title: "Deadline", listed: false,
    seats: [{ engine }, "host"], clock: { initialMs: 1_000, incrementMs: 0 },
  });
  now += 500;
  const matches = new Matches(db, () => now);
  const turn = matches.engineRequest(room.id)!;
  now += 500;
  matches.playEngine(turn, { fields: {} }, { algorithm: "mcts", evaluator: "positional", visits: 1, temperature: 0 });
  const view = matches.view(room.id, host);
  assert.deepEqual(view.game.tree.nodes.map(node => node.event), [{ kind: "timeout", actor: 0 }]);
  assert.deepEqual(view.seats[0].engine, engine);
  assert.equal(view.revision, room.revision + 1);
  assert.deepEqual(matches.expireClocks(), []);
});
