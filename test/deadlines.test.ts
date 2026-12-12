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
