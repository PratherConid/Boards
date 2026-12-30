import assert from "node:assert/strict";
import test from "node:test";
import { compileClegBoard } from "../src/core/cleg/index.js";
import { goBoard, standardGoOptions } from "../src/games/go/config.js";
import { readMatchFile, writeMatchFile } from "../src/match/files.js";
import { MatchSession } from "../src/match/session.js";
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
  assert.equal(compileClegBoard("gtsqB(2, 2, 2);").vertices.length, 12);
  assert.equal(compileClegBoard("rectdB(5, 5, 2);").edges.length, 48);
  const twisted = compileClegBoard("twsqB(2, 2, 2);");
  assert.deepEqual([twisted.vertices.length, twisted.edges.length], [16, 20]);
});

test("Boards JSON preserves a random Cleg board, its seed and move vertex IDs", () => {
  const rules = { ...standardGoOptions(), ...goBoard("rectB(randInt(3, 13), 3);", 314) };
  const played = new MatchSession({ game: "go", rules }, "Seeded game");
  played.submit(0, [1, played.game.actions(0).finish]);
  const restored = readMatchFile("go.json", writeMatchFile("go.json", played));
  assert.deepEqual(restored.config, played.config);
  assert.equal(restored.game.view(restored.head).pieces[1]?.color, 0);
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
