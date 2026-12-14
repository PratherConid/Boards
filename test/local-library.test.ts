import assert from "node:assert/strict";
import test from "node:test";
import { MatchSession } from "../src/match/session.js";
import { LocalLibrary } from "../src/web/local-library.js";

test("local games keep their positions when switching within a tab", async () => {
  const library = new LocalLibrary();
  const chess = library.add(new MatchSession({ game: "chess" }, "My Chess"));
  const othello = library.add(new MatchSession({ game: "othello" }, "My Othello"));
  const match = library.open(chess);
  await match.submit(0, [12, 28, match.session.game.actions(0).finish]);
  await match.sendChat("Opening idea");
  const other = library.open(othello);
  assert.equal(other.session.game.info.id, "othello");
  assert.deepEqual(other.messages, []);
  assert.equal(library.active, othello);
  assert.deepEqual(library.cards().map(({ id, detail }) => [id, detail]), [
    [othello, "Othello · Ply 0"], [chess, "Chess · Ply 1"],
  ]);
  assert.equal(library.open(chess).session.head, match.session.head);
  assert.equal(library.open(chess).messages[0].text, "Opening idea");
  const freshLibrary = new LocalLibrary();
  assert.deepEqual(freshLibrary.cards(), []);
  assert.throws(() => freshLibrary.open(chess), /Local game unavailable/);
});
