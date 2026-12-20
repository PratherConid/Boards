import assert from "node:assert/strict";
import test from "node:test";
import { compileClegBoard } from "../src/core/cleg/index.js";
import { restoreGame } from "../src/games/catalog.js";
import { convertGoes } from "../src/games/go/goes-record.js";
import { readMatchFile } from "../src/match/files.js";
import { withNodeClegFonts } from "../src/terminal/cleg-files.js";
import { clegReference } from "../src/web/cleg-reference/index.js";
import type { ReferencePage } from "../src/web/reference.js";

test("every program in the Cleg reference builds a board", async () => {
  async function check(page: ReferencePage) {
    for (const { title, example } of [page, ...(page.groups ?? [])]) {
      if (example) await assert.doesNotReject(withNodeClegFonts(() => compileClegBoard(example)), title);
    }
    for (const child of page.children ?? []) await check(child);
  }
  await check(clegReference);
});

test("Cleg functions, loops, and modifiers build the graph used by a Go match", () => {
  const program = `
    number grow(number width) {
      for (number i = 0; i < 2; i = i + 1) { width = width + 1; }
      return width;
    }
    egr grid = rectB(grow(1), 2);
    modify([edgeSplit(2)], grid);
  `;
  const board = compileClegBoard(program);
  assert.equal(board.vertices.length, 13);
  assert.equal(board.edges.length, 14);
  assert.deepEqual(board.vertices[0].position, [-2, -1]);
  const match = readMatchFile("split.cleg", program);
  assert.deepEqual(match.game.info.board.edges, board.edges);
  assert.equal(compileClegBoard("torusB(4, 4);").edges.length, 32);
  assert.equal(compileClegBoard("hexGridB(3, 3);").edges.length, 16);
});

test("a finished Goes record uses its board seed and preserves move vertex IDs", () => {
  const boardDescr = "rectB(randInt(3, 13), 3);";
  const preset = { boardDescr, numPlayers: 2, numStones: 2,
    turnList: [{ player: 1, stones: [1, 0] }, { player: 2, stones: [0, 1] }] };
  const moves = [{ pos: 1, stone: 1 }];
  const saved = convertGoes({ config: { ...preset, boardSeed: 314 }, moves }, "Seeded game");
  const restored = restoreGame(saved);
  assert.deepEqual(restored.info.board.vertices, compileClegBoard(boardDescr, 314).vertices);
  assert.equal(restored.view(saved.head).pieces[1]?.color, 0);
  assert.throws(() => convertGoes({ config: preset, moves }, "Missing seed"), /needs a board seed/);
  assert.doesNotThrow(() => convertGoes({ config: { ...preset, boardDescr: "rectB(3, 3);" }, moves }, "Fixed board"));
});

test("Cleg accepts large lattices and bounds program execution", () => {
  assert.throws(() => compileClegBoard("lineB(2)", NaN), /unsigned 32-bit/);
  assert.throws(() => compileClegBoard("number f() { return f(); } lineB(f());"), /nesting/);
  assert.throws(() => compileClegBoard("1 + 2;"), /must produce an egr/);
  assert.throws(() => compileClegBoard("rectB(1000000, 1000000);"), /evaluation budget/);
  assert.throws(() => compileClegBoard("number spin() { for (;;) { } return 1; } rectB(spin(), 3);"), /evaluation budget/);
  assert.equal(compileClegBoard("rectB(129, 128)").vertices.length, 129 * 128);
});

test("Cleg text boards load the bundled font in the command-line environment", async () => {
  const program = 'strB("GO", "OpenSans-Bold", 12, 12);';
  const board = await withNodeClegFonts(() => compileClegBoard(program));
  assert.ok(board.vertices.length > 10);
  assert.ok(board.edges.length > 0);
  assert.deepEqual(readMatchFile("text.cleg", program).game.info.board.vertices, board.vertices);
});
