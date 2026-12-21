import assert from "node:assert/strict";
import test from "node:test";
import { compileClegBoard } from "../src/core/cleg/index.js";
import { gameRecordHeader, openGame, restoreGame } from "../src/games/catalog.js";
import { chessBoard } from "../src/games/chess/board.js";
import { xiangqiBoard } from "../src/games/chess/position.js";
import { chessRules } from "../src/games/chess/rules.js";
import { chessPiece } from "../src/games/chess/web/piece-meshes.js";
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

test("only rectangular Chess grids offer a choice of board style", () => {
  for (const source of ["rectB(8,8);", "prod(lineB(8),regpolyB(8));", "trihexB(5);", "cublatB(4,4,4);"]) {
    const game = openGame({ game: "chess", ...chessBoard(compileClegBoard(source)) });
    const presenter = boardPresenter(game.info);
    const options = presenter.displayChoices![0].options.map(option => option.label);
    const rectangle = source.startsWith("rectB");
    assert.deepEqual(options, rectangle ? ["Chess", "Chinese chess", "Graph"] : ["Graph"]);
    const surface = presenter.prepare(game.info);
    assert.equal(surface.pointName, rectangle ? "squares" : "vertices");
    if (!rectangle) assert.equal(surface.base.filter(i => i.mesh === "rod").length, game.info.board.edges.length);
  }
});

test("Chinese chess draws the configured palaces and splits files only between ranks", () => {
  for (const height of [9, 10]) {
    const { info } = openGame({ ...xiangqiBoard, dimensions: { width: 9, height }, palaceCenters: ["b2", "h8"] });
    const choice = boardPresenter(info).displayChoices![0];
    const display = new Map([[choice, choice.options.findIndex(o => o.label === "Chinese chess")]]);
    const scene = boardPresenter(info, { display }).prepare(info);
    const { points, spacing } = scene.layout;
    const ink = scene.base.filter(i => i.overlay && !i.graphic);
    const diagonals = ink.filter(i => i.axes[0][0] && i.axes[0][1]);
    assert.equal(diagonals.length, 8);
    for (const label of ["b2", "h8"]) {
      const [x, y] = points[info.board.vertices.findIndex(v => v.label === label)];
      assert.equal(diagonals.filter(i => Math.hypot(i.at[0] - x, i.at[1] - y) < spacing).length, 4);
    }
    const centerFile = ink.filter(i => i.at[0] === 0 && i.axes[0][0] === 0);
    assert.equal(centerFile.length, height === 10 ? 2 : 1);
    if (height === 10) {
      for (const line of centerFile) assert.ok(Math.abs(Math.abs(line.at[1]) - line.axes[0][1] - spacing / 2) < 1e-8);
    } else {
      assert.ok(ink.some(i => i.at[1] === 0 && i.axes[1][1] > spacing / 4), "the shared rank is shaded");
    }
    assert.deepEqual(scene.base.filter(i => i.vertex !== undefined).map(i => i.vertex), points.map((_, i) => i));
  }
});

test("ordinary graph chess centers each tied rank by file and depth and leaves shared neighbors empty", () => {
  const board = compileClegBoard("cublatB(4, 3, 3);");
  const rules = chessRules({ variant: "graph", board, checkAttackOnKing: false });
  const pieces = rules.view(rules.initial).pieces;
  const back = ["rook", "knight", "bishop", "queen", "king", "bishop", "knight", "rook"];
  for (const color of [0, 1]) {
    const at = (label: number) => pieces[label - 1 + 8 * color];
    assert.deepEqual([25, 2, 14, 26, 3, 15, 27, 4].map(at), back.map(kind => ({ kind, color })));
    for (const label of [1, 13, 16, 28]) assert.deepEqual(at(label), { kind: "pawn", color });
  }
  assert.ok(board.vertices.every(({ position }, i) => position[1] !== 0 || pieces[i] === null));
  assert.deepEqual(openGame(rules.resolved).view(0).pieces, pieces);
  assert.throws(() => chessRules({ variant: "graph", board: compileClegBoard("lineB(19);") }), /overlap/);
});

test("Chess shuffles the same eight pieces on both sides and saves the resulting position", () => {
  const seed = 42;
  const standard = chessRules({ seed });
  const order = standard.view(standard.initial).pieces.slice(0, 8).map(p => p!.kind);
  const usual = openGame({ game: "chess" }).view(0).pieces.slice(0, 8).map(p => p!.kind);
  assert.notDeepEqual(order, usual);
  assert.deepEqual([...order].sort(), usual.sort());
  assert.match(standard.resolved.fen!, / w - - 0 1$/);

  for (const source of ["rectB(8,8);", "rectB(5,8);", "prod(lineB(9),regpolyB(6));", "trihexB(5);", "cublatB(4,3,3);"]) {
    const board = chessBoard(compileClegBoard(source));
    const base = { game: "chess" as const, ...board, checkAttackOnKing: false };
    const fixed = chessRules(base);
    const game = openGame({ ...base, seed });
    const { config } = game;
    assert.ok(config.game === "chess" && !("seed" in config));
    const before = fixed.view(fixed.initial).pieces;
    const after = game.view(0).pieces;
    const sites = fixed.board.vertices.map(({ position: [x, y, z = 0] }, i) => ({ x, y, z, i }));
    sites.sort((a, b) => a.y - b.y || a.x - b.x || a.z - b.z);
    for (const color of [0, 1]) {
      const rank = sites.filter(({ i }) => before[i]?.color === color && before[i]?.kind !== "pawn");
      assert.deepEqual(rank.map(({ i }) => after[i]), order.map(kind => ({ kind, color })), source);
    }
    before.forEach((piece, i) => {
      if (!piece || piece.kind === "pawn") assert.deepEqual(after[i], piece, source);
    });
    const saved = { ...gameRecordHeader(game, "Shuffle", 0), tree: game.record() };
    assert.deepEqual(restoreGame(JSON.parse(JSON.stringify(saved))).view(0), game.view(0));
  }
  assert.throws(() => chessRules({ variant: "graph", board: compileClegBoard("lineB(9);"), seed }), /16 vertices/);
});

test("graph pawns advance on every edge ahead and promote only where none continue", () => {
  // At V4 the edge to V11 is straight and those to V3 and V7 are slanted.
  const snub = chessRules({ variant: "graph", board: compileClegBoard("snubsqB(3,3);"), position: "w KV1 PV4 kV24" });
  assert.deepEqual(new Set(snub.input(snub.initial).inspect([3]).vertices), new Set([10, 2, 6]));

  const board = compileClegBoard("twsqB(7,7,2);");
  const start = chessRules({ variant: "graph", board });
  const step = start.input(start.initial).inspect([15, 40]); // V16–V41, followed by two slanted edges
  assert.equal(step.finishKind, "move");
  assert.deepEqual(step.options, []);
  const far = chessRules({ variant: "graph", board, position: "w KV1 PV178 kV196" });
  assert.equal(far.input(far.initial).inspect([177, 179]).options.length, 4);
});

test("graph pawns capture on slanted edges or across one edge from a straight step", () => {
  const targets = (source: string, position: string, from: number) =>
    openGame({ game: "chess", variant: "graph", board: compileClegBoard(source), position }).actions(0, [from]).vertices;
  const triangle = "KV7 PV1 pV2 pV3 kV10";
  assert.deepEqual(targets("triB(4);", "w " + triangle, 0), [1, 2]);
  assert.deepEqual(targets("triB(4);", "b " + triangle, 1), [0]);
  // V8 is straight ahead. V9 and V17 are one edge away on that same rank.
  assert.deepEqual(targets("cublatB(3, 3, 3);", "w KV1 PV5 pV9 pV17 kV27", 4), [7, 8, 16]);
  assert.deepEqual(targets("lineB(9);", "w KV1 RV2 PV5 kV9", 4), []);
});

test("check glows stay behind the King or General through selection, focus and checkmate", () => {
  const fen = "4r2k/8/8/8/8/8/8/4K3 w - - 0 1";
  assert.equal(openGame({ game: "chess", fen, checkAttackOnKing: false }).view(0).highlighted, undefined);
  for (const config of [
    { game: "chess", fen },
    { ...xiangqiBoard, fen: "3gt4/9/9/9/9/9/9/9/9/4G4 w - - 0 1" },
    { game: "chess", variant: "hexagonal", size: 3 },
    { game: "chess", variant: "graph", board: compileClegBoard("cublatB(3,3,3);"), position: "w KV1 rV2 kV27" },
  ] as const) {
    const game = openGame(config);
    const position = game.view(0);
    const royal = position.pieces.findIndex(p => p?.color === 0 && (p.kind === "king" || p.kind === "general"));
    assert.deepEqual(position.highlighted, [royal]);
    if (game.info.board.tiling?.shape === "hexagon") assert.equal(position.result?.kind, "checkmate");
    const selected = position.result ? [] : [royal];
    const choice = boardPresenter(game.info).displayChoices![0];
    for (const index of choice.options.keys()) {
      const display = new Map([[choice, index]]);
      const scene = boardPresenter(game.info, { display }).prepare(game.info);
      const { instances } = scene.frame({ position, selected, enabled: [], focus: royal }, 0);
      const glow = instances.find(i => i.overlay === "translucent")!;
      const piece = instances.find(i => i.vertex === royal && !i.overlay)!;
      assert.ok(glow.graphic && scene.graphics?.includes(glow.graphic));
      assert.deepEqual(glow.at.slice(0, 2), piece.at.slice(0, 2));
      if (piece.billboardDepth !== undefined) assert.ok(glow.billboardDepth! < piece.billboardDepth);
      else assert.ok(glow.at[2] < piece.at[2] - piece.axes[2][2]);
    }
  }
});

test("graph chess uses the shared rules, custom pieces and camera-facing pieces and marks", () => {
  const board = compileClegBoard("cublatB(3, 3, 3);");
  const start = { game: "chess", variant: "graph", board, position: "w KV1 RV2 PV5 kV27" } as const;
  const game = openGame(start);
  assert.deepEqual(game.info.board.vertices, board.vertices);
  assert.deepEqual(game.actions(0, [4]).vertices, [7]);
  assert.equal(game.actions(0, [4, 7]).options.length, 4, "promote where no forward edge remains");
  const program = "attacks(A,T) :- source(A), adjacent(A,T).\npseudoLegalMove(A,T) :- attacks(A,T), available(T).";
  const custom = openGame({ ...start, position: "w KV1 CV2 JV5 kV27", customPieces: [{ name: "jumper", symbol: "J", program }] });
  assert.ok(custom.actions(0, [4]).vertices.includes(3));
  assert.deepEqual(openGame(custom.config).view(0).pieces[4], { color: 0, kind: "jumper", symbol: "J" });
  const enabled = game.actions(0, [1]).vertices;
  assert.ok(enabled.includes(2));
  const scene = boardPresenter(game.info).prepare(game.info);
  assert.equal(scene.base.filter(i => i.mesh === "rod").length, board.edges.length);
  const { instances } = scene.frame({ position: game.view(0), enabled, selected: [1] }, 0);
  const facing = instances.filter(i => i.billboardDepth !== undefined);
  assert.equal(facing.filter(i => i.mesh === "quad" && i.graphic).length, 4);
  assert.equal(facing.filter(i => i.mesh === "circle").length, enabled.length);
  assert.equal(facing.filter(i => i.mesh === "ring").length, 1);
  const token = scene.frame({ position: custom.view(0), enabled: [], selected: [] }, 0);
  assert.ok(token.instances.some(i => i.graphic === chessPiece("cannon", 0).top && i.billboardDepth !== undefined));
  assert.ok(token.instances.some(i => i.graphic === "J" && i.billboardDepth !== undefined));
});
