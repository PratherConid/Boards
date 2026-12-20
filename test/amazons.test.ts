import assert from "node:assert/strict";
import test from "node:test";
import { compileClegBoard } from "../src/core/cleg/index.js";
import { GameTree } from "../src/core/game-tree.js";
import { amazonsRules } from "../src/games/amazons/rules.js";
import { gameRecordHeader, openGame, restoreGame } from "../src/games/catalog.js";
import { chessLayout } from "../src/games/chess/board.js";
import { boardPresenter } from "../src/web/board-presenters.js";

test("Amazons requires the arrow, previews the move, and detects a trapped player", () => {
  const game = new GameTree(amazonsRules());
  const shifted = game.selectLabels(0, [], ["d1", "d2"]);
  assert.equal(game.actions(0, shifted).finishKind, null);
  assert.ok(game.actions(0, shifted).vertices.includes(shifted[0]), "the moved amazon vacated the arrow target");
  assert.equal(game.preview(0, shifted)?.[shifted[1]]?.kind, "amazon");
  assert.equal(game.view(0).pieces[shifted[1]], null);
  const finish = game.actions(0).finish;
  const alternate = game.branch(0, [...shifted, shifted[0], finish]);
  assert.equal(game.view(alternate).pieces[shifted[0]]?.kind, "arrow");

  const opening = [
    ["a4", "a1", "a2"], ["d10", "d2", "b2"], ["d1", "b1", "c2"], ["d2", "h2", "d2"],
    ["j4", "j1", "j2"], ["h2", "h1", "h2"], ["g1", "c1", "d1"], ["h1", "i1", "i2"],
  ];
  const head = opening.reduce((node, move) => game.branch(node, [...game.selectLabels(node, [], move), finish]), 0);
  assert.deepEqual(game.view(head).result, { kind: "no-moves", winners: [1], reason: "No legal move" });
});

test("ordinary Amazons measures each side independently and cylinders join the outside files", () => {
  const rectangle = chessLayout(compileClegBoard("rectB(8,11);"));
  const cylinder = chessLayout(compileClegBoard("prod(lineB(11),regpolyB(8));"));
  for (const board of [rectangle, cylinder]) {
    const rules = amazonsRules(board);
    assert.equal(rules.resolved.position, "w\nQc1 Qf1 Qa4 Qh4\nqa8 qh8 qc11 qf11");
    const game = new GameTree(amazonsRules({ ...board, position: "w Qa1 qd11 Xb1" }));
    assert.equal(game.actions(0, [0]).vertices.includes(7), board.variant === "cylinder");
    assert.equal(game.actions(0, [0, 7]).vertices.includes(0), board.variant === "cylinder");
  }
  assert.throws(() => amazonsRules(chessLayout(compileClegBoard("rectB(3,6);"))), /overlap/);
});

test("randomized hexagons and spatial boards store the actual queens and use the matching view", () => {
  for (const source of ["trihexB(3);", "cublatB(3,3,3);"]) {
    const layout = chessLayout(compileClegBoard(source));
    assert.throws(() => amazonsRules(layout), /Ordinary/);
    const game = openGame({ game: "amazons", ...layout, seed: 43 });
    const { config } = game;
    assert.ok(config.game === "amazons" && config.position && !("seed" in config));
    const position = game.view(0);
    for (const color of [0, 1]) assert.equal(position.pieces.filter(p => p?.color === color).length, 4);
    const selected = [game.actions(0).vertices[0]];
    const enabled = game.actions(0, selected).vertices;
    const board = boardPresenter("amazons").prepare(game.info);
    const { instances } = board.frame({ position, enabled, selected }, 0);
    if (layout.variant === "graph") {
      assert.equal(board.base.filter(i => i.mesh === "rod").length, layout.board.edges.length);
      const facing = instances.filter(i => i.billboardDepth !== undefined);
      assert.equal(facing.filter(i => i.graphic).length, 8);
      assert.equal(facing.filter(i => i.mesh === "ring").length, 1);
      assert.equal(facing.filter(i => i.mesh === "circle").length, enabled.length);
    } else {
      assert.equal(game.info.board.tiling?.shape, "hexagon");
      assert.ok(instances.some(i => i.mesh === "hexFlat" && i.overlay));
    }
    assert.deepEqual(openGame(config).view(0), position);
  }
  assert.throws(() => amazonsRules({ ...chessLayout(compileClegBoard("lineB(7);")), seed: 1 }), /8 cells/);
});

test("edited Amazons programs filter dead ends, shoot after relocation and replay with blocked cells", () => {
  const layout = chessLayout(compileClegBoard("lineB(7);"));
  const programs = {
    base_definitions: "stepTo(A,T) :- link(A,T), different(A,0).",
    queen: "pseudoLegalMove(A,T) :- source(A), stepTo(A,T).",
  };
  const game = openGame({ game: "amazons", ...layout, position: "b qV2 QV7 XV4", programs });
  const { config } = game;
  assert.equal(game.view(0).actor, 1);
  assert.deepEqual(game.actions(0, [1]).vertices, [2], "V1 would leave no legal shot");
  assert.deepEqual(game.actions(0, [1, 2]).vertices, [1], "only the vacated cell is empty");
  const head = game.branch(0, [1, 2, 1, game.actions(0).finish]);
  const saved = { ...gameRecordHeader(game, "Path", head), tree: game.record() };
  const restored = restoreGame(JSON.parse(JSON.stringify(saved)));
  assert.deepEqual(restored.view(head), game.view(head));
  assert.deepEqual(restored.actions(0, [1]).vertices, [2]);
  assert.throws(() => amazonsRules({ ...layout, position: "w QV1 qV1" }), /More than one/);
  assert.throws(() => amazonsRules({ programs: { base_definitions: "free(A) :- empty(A)." } }), /Base Definitions/);
});
