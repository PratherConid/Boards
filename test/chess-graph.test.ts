import assert from "node:assert/strict";
import test from "node:test";
import { compileClegBoard } from "../src/core/cleg/index.js";
import { gameRecordHeader, prepareGame, restoreGame } from "../src/games/catalog.js";
import { chessBoard } from "../src/games/chess/board.js";
import { chessRules } from "../src/games/chess/rules.js";
import { boardPresenter } from "../src/web/board-presenters.js";

test("Cleg recognizes chess tilings from their edges and keeps other embeddings", () => {
  const hex = compileClegBoard("trihexB(5);");
  assert.deepEqual(chessBoard(hex), { variant: "hexagonal", size: 6 });
  assert.deepEqual(hex.edges, chessRules({ variant: "hexagonal", size: 6 }).board.edges);
  assert.deepEqual(chessBoard(compileClegBoard("prod(regpolyB(8), lineB(6));")),
    { variant: "cylinder", dimensions: { width: 8, height: 6 } });
  const grid = compileClegBoard("rectB(8, 8);");
  assert.deepEqual(chessBoard(grid), { variant: "standard" });
  const rewired = { ...grid, edges: [...grid.edges.slice(0, -1), [61, 63] as const] };
  assert.deepEqual(chessBoard(rewired), { variant: "graph", board: rewired });
});

test("ordinary graph chess centers each tied rank by file and depth and leaves shared neighbors empty", () => {
  const board = compileClegBoard("cublatB(4, 3, 3);");
  const rules = chessRules({ variant: "graph", board, checkAttackOnKing: false });
  const pieces = rules.view(0).pieces;
  const back = ["rook", "knight", "bishop", "queen", "king", "bishop", "knight", "rook"];
  for (const color of [0, 1]) {
    const at = (label: number) => pieces[label - 1 + 8 * color];
    assert.deepEqual([25, 2, 14, 26, 3, 15, 27, 4].map(at), back.map(kind => ({ kind, color })));
    for (const label of [1, 13, 16, 28]) assert.deepEqual(at(label), { kind: "pawn", color });
  }
  assert.ok(board.vertices.every(({ position }, i) => position[1] !== 0 || pieces[i] === null));
  assert.deepEqual(chessRules(rules.resolved).view(0).pieces, pieces);
  assert.throws(() => chessRules({ variant: "graph", board: compileClegBoard("lineB(19);") }), /overlap/);
});

test("graph chess scatters two full armies once and saves the actual opening", () => {
  const board = compileClegBoard("cublatB(4, 4, 4);");
  const { game, config } = prepareGame({ game: "chess", variant: "graph", board, seed: 42 });
  assert.ok(config.game === "chess" && config.variant === "graph" && config.position && !("seed" in config));
  const pieces = game.view(0).pieces;
  const standard = chessRules().view(0).pieces;
  for (const color of [0, 1]) {
    const army = (cells: typeof pieces) => cells.flatMap(p => p?.color === color ? [p.kind] : []).sort();
    assert.deepEqual(army(pieces), army(standard));
  }
  const saved = { ...gameRecordHeader(game, config, "Cube", 0), tree: game.record() };
  const replay = restoreGame(JSON.parse(JSON.stringify(saved)));
  assert.deepEqual(replay.view(0), game.view(0));
  assert.throws(() => chessRules({ variant: "graph", board: compileClegBoard("lineB(31);"), seed: 42 }), /32 vertices/);
});

test("graph pawns advance on every edge ahead and promote only where none continue", () => {
  // At V4 the edge to V11 is straight and those to V3 and V7 are slanted.
  const snub = chessRules({ variant: "graph", board: compileClegBoard("snubsqB(3,3);"), position: "w KV1 PV4 kV24" });
  assert.deepEqual(new Set(snub.input.inspect(0, [3]).vertices), new Set([10, 2, 6]));

  const board = compileClegBoard("twsqB(7,7,2);");
  const start = chessRules({ variant: "graph", board });
  const step = start.input.inspect(0, [15, 40]); // V16–V41, followed by two slanted edges
  assert.ok(step.canFinish);
  assert.deepEqual(step.options, []);
  const far = chessRules({ variant: "graph", board, position: "w KV1 PV178 kV196" });
  assert.equal(far.input.inspect(0, [177, 179]).options.length, 4);
});

test("graph pawns capture on slanted edges or across one edge from a straight step", () => {
  const targets = (source: string, position: string, from: number) =>
    chessRules({ variant: "graph", board: compileClegBoard(source), position }).input.inspect(0, [from]).vertices;
  const triangle = "KV7 PV1 pV2 pV3 kV10";
  assert.deepEqual(targets("triB(4);", "w " + triangle, 0), [1, 2]);
  assert.deepEqual(targets("triB(4);", "b " + triangle, 1), [0]);
  // V8 is straight ahead. V9 and V17 are one edge away on that same rank.
  assert.deepEqual(targets("cublatB(3, 3, 3);", "w KV1 PV5 pV9 pV17 kV27", 4), [7, 8, 16]);
  assert.deepEqual(targets("lineB(9);", "w KV1 RV2 PV5 kV9", 4), []);
});

test("graph chess uses the shared rules, editable pawns and camera-facing pieces and marks", () => {
  const board = compileClegBoard("cublatB(3, 3, 3);");
  const start = { game: "chess", variant: "graph", board, position: "w KV1 RV2 PV5 kV27" } as const;
  const { game } = prepareGame(start);
  assert.deepEqual(game.info.board.vertices, board.vertices);
  assert.deepEqual(game.actions(0, [4]).vertices, [7]);
  assert.equal(game.actions(0, [4, 7]).options.length, 4, "promote where no forward edge remains");
  const pawn = "attacks(A,T) :- source(A), adjacent(A,T).\npseudoLegalMove(A,T) :- attacks(A,T), available(T).";
  assert.ok(prepareGame({ ...start, programs: { pawn } }).game.actions(0, [4]).vertices.includes(3));
  const enabled = game.actions(0, [1]).vertices;
  assert.ok(enabled.includes(2));
  const scene = boardPresenter("chess").prepare(game.info);
  assert.equal(scene.base.filter(i => i.mesh === "rod").length, board.edges.length);
  const { instances } = scene.frame({ position: game.view(0), enabled, selected: [1] }, 0);
  const facing = instances.filter(i => i.billboardDepth !== undefined);
  assert.equal(facing.filter(i => i.mesh === "quad" && i.graphic).length, 4);
  assert.equal(facing.filter(i => i.mesh === "circle").length, enabled.length);
  assert.equal(facing.filter(i => i.mesh === "ring").length, 1);
});
