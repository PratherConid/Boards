import assert from "node:assert/strict";
import test from "node:test";
import { MatchSession } from "../src/match/session.js";
import { LocalLibrary } from "../src/web/local-library.js";

test("local games keep their positions when switching within a tab", () => {
  const library = new LocalLibrary();
  const chess = library.add(new MatchSession({ game: "chess" }, "My Chess"));
  const othello = library.add(new MatchSession({ game: "othello" }, "My Othello"));
  const match = library.open(chess);
  match.submit(0, [12, 28, match.game.actions(0).finish]);
  assert.equal(library.open(othello).game.info.id, "othello");
  assert.equal(library.active, othello);
  assert.deepEqual(library.cards().map(({ id, detail }) => [id, detail]), [
    [othello, "Othello · Ply 0"], [chess, "Chess · Ply 1"],
  ]);
  assert.equal(library.open(chess).head, match.head);
  const freshLibrary = new LocalLibrary();
  assert.deepEqual(freshLibrary.cards(), []);
  assert.throws(() => freshLibrary.open(chess), /Local game unavailable/);
});
