import assert from "node:assert/strict";
import test from "node:test";
import { gameRecordHeader, openGame, restoreGame } from "../src/games/catalog.js";
import { canExportPgn } from "../src/games/chess/pgn-export.js";
import { chessDefaults, chessRules } from "../src/games/chess/rules.js";

test("custom Chess pieces use additional definitions and survive branch replay", () => {
  const baseDefinitions = "leap(A,T) :- straight(A,B,T).";
  const customPieces = [{
    name: "jumper", symbol: "J",
    program: `slide(A,T) :- source(A), leap(A,T).
      attacks(A,T) :- slide(A,T).
      pseudoLegalMove(A,T) :- attacks(A,T), empty(T).`,
  }];
  const fen = "rjbqkbjr/pppppppp/8/8/8/8/PPPPPPPP/RJBQKBJR w KQkq - 0 1";
  const game = openGame({ game: "chess", fen, baseDefinitions, customPieces });
  const { config } = game;
  assert.ok(config.game === "chess");
  assert.deepEqual(config.customPieces, customPieces);
  assert.equal(config.baseDefinitions, baseDefinitions);
  assert.equal(canExportPgn(config), false);
  const { finish } = game.actions(0);
  assert.deepEqual(game.actions(0, [1]).vertices, [17], "b1 can jump over b2 to b3");
  const next = game.branch(0, [1, 17, finish]);
  assert.deepEqual(game.actions(next, [57]).vertices, [41], "Black uses the same rule");
  game.branch(0, [6, 22, finish]);
  const saved = { ...gameRecordHeader(game, "Jumpers", next), tree: game.record() };
  const replay = restoreGame(JSON.parse(JSON.stringify(saved)));
  assert.deepEqual(replay.history(), game.history());
  assert.deepEqual(replay.actions(next, [57]), game.actions(next, [57]));
  assert.ok(!openGame({ game: "chess" }).actions(0, [1]).vertices.includes(17));
});

test("the Chinese chess cannon moves freely but needs exactly one screen to attack or capture", () => {
  const game = openGame({ game: "chess", fen: "7k/8/n7/8/P7/8/C7/7K w - - 0 1" });
  const { config } = game;
  assert.ok(!("customPieces" in config));
  assert.equal(canExportPgn(config), false);
  const moves = game.actions(0, [8]);
  assert.deepEqual(new Set(moves.vertices), new Set([0, 9, 10, 11, 12, 13, 14, 15, 16, 40]));
  const capture = game.branch(0, [8, 40, moves.finish]);
  assert.equal(game.describe(capture).label, "Cxa6");
  assert.equal(game.view(capture).pieces[40]?.kind, "cannon");
  const targets = (fen: string) => openGame({ game: "chess", fen }).actions(0, [8]).vertices;
  assert.ok(!targets("7k/8/n7/8/8/8/C7/7K w - - 0 1").includes(40));
  assert.ok(!targets("7k/8/n7/P7/p7/8/C7/7K w - - 0 1").includes(40));
  assert.ok(targets("7k/8/n7/8/p7/8/C7/7K w - - 0 1").includes(40));
  assert.equal(openGame({ game: "chess", fen: "k7/8/8/8/P7/8/C7/7K b - - 0 1" }).view(0).notice, "Check");
});

test("the horse's first orthogonal step can be blocked by either color", () => {
  // d5 blocks both upward moves, e4 blocks both rightward moves. The horse can take b5.
  const fen = "7k/8/8/1n1P4/3Hp3/8/8/7K w - - 0 1";
  const targets = (position: string) => openGame({ game: "chess", fen: position }).actions(0, [27]).vertices;
  assert.deepEqual(new Set(targets(fen)), new Set([10, 12, 17, 33]));
  assert.equal(targets(fen.replace("H", "N")).length, 8);
});

test("elephants stay on their half of a 9×10 board and need a clear eye", () => {
  const position = "8k/9/9/9/2e6/2E6/3p5/n8/9/8K";
  const targets = (side: string, from: number) => openGame({ game: "chess",
    variant: "rectangular", dimensions: { width: 9, height: 10 }, fen: `${position} ${side} - - 0 1`,
  }).actions(0, [from]).vertices;
  assert.deepEqual(targets("w", 38), [18]); // c5 can capture a3, but d4 blocks e3.
  assert.deepEqual(new Set(targets("b", 47)), new Set([63, 67])); // c6 to a8 or e8.
});

test("Chess protects the default programs, piece names and symbols", () => {
  const piece = { name: "scout", symbol: "U", program: chessDefaults().programs.knight };
  // @ts-expect-error Imported records can attempt to replace built-in programs.
  assert.throws(() => openGame({ game: "chess", programs: { pawn: "bad(X)." } }), /programs/);
  assert.throws(() => chessRules({ baseDefinitions: "free(A) :- empty(A)." }), /Base Definitions.*empty/);
  assert.throws(() => chessRules({ baseDefinitions: "straight(A,A,A) :- cell(A)." }), /redefine.*straight/);
  for (const name of ["Rook", "WHITE", "Scout", "Cannon", "elephant", "HORSE", "General", "Advisor", "Chariot", "Soldier"]) {
    assert.throws(() => chessRules({ customPieces: [piece, { ...piece, name, symbol: "Z" }] }), /piece name/);
  }
  for (const symbol of ["n", "u", "c", "E", "H", "s", "T", "a", "G"]) {
    assert.throws(() => chessRules({ customPieces: [piece, { ...piece, name: "jumper", symbol }] }), /symbol/);
  }
  assert.throws(() => chessRules({ customPieces: [{ ...piece, program: "attacks(A,T) :- source(A), cell(T)." }] }), /scout program.*pseudoLegalMove/);
  const program = "attacks(A,A) :- source(A). pseudoLegalMove(A,999) :- source(A).";
  assert.throws(() => chessRules({ fen: "7k/8/8/8/8/8/8/U6K w - - 0 1", customPieces: [{ ...piece, program }] }), /scout program.*outside/);
});
