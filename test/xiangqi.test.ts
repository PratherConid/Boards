import assert from "node:assert/strict";
import test from "node:test";
import { compileClegBoard } from "../src/core/cleg/index.js";
import { openGame } from "../src/games/catalog.js";
import { chessBoard } from "../src/games/chess/board.js";
import { xiangqiBoard, xiangqiOpening } from "../src/games/chess/position.js";
import { chessRules } from "../src/games/chess/rules.js";

test("the Xiangqi opening is an ordinary Chess position with 44 moves and 1,920 replies", () => {
  const game = openGame(xiangqiOpening);
  const { config } = game;
  assert.ok(config.game === "chess" && config.variant === "rectangular");
  assert.equal(config.fen, "theagaeht/9/1c5c1/s1s1s1s1s/9/9/S1S1S1S1S/1C5C1/9/THEAGAEHT w - - 0 1");
  assert.deepEqual(config.palaceCenters, ["e2", "e9"]);
  assert.ok(!("opening" in config));
  const reopened = openGame(config);
  assert.deepEqual(game.info.seats, ["White", "Black"]);
  assert.deepEqual(reopened.info.seats, game.info.seats);
  assert.deepEqual(reopened.view(0), game.view(0));
  const moves = (node: number) => {
    const { vertices, finish } = game.actions(node);
    return vertices.flatMap(a => game.actions(node, [a]).vertices.map(b => [a, b, finish]));
  };
  const first = moves(0);
  assert.equal(first.length, 44);
  assert.equal(first.reduce((n, actions) => n + moves(game.branch(0, actions)).length, 0), 1920);
});

test("Xiangqi adapts both armies to the selected graph and reopens without regenerating them", () => {
  for (const source of ["rectB(8,8)", "rectB(10,10)", "prod(lineB(10),regpolyB(9))", "trihexB(5)", "cublatB(4,4,4)", "triB(9)"]) {
    const layout = chessBoard(compileClegBoard(source + ";"));
    const game = openGame({ game: "chess", ...layout, opening: "xiangqi" });
    const { config } = game;
    const start = game.view(0);
    const army = (color: number) => start.pieces.flatMap(p => p?.color === color ? [p.kind] : []).sort();
    assert.deepEqual(army(0), army(1), source);
    if (source !== "triB(9)") assert.equal(army(0).length, 16, source);
    assert.deepEqual(openGame(config).view(0), start, source);
    assert.ok(config.game === "chess" && config.variant === layout.variant);
    if (source === "rectB(10,10)") assert.deepEqual(config.palaceCenters, ["e2", "f9"]);
  }
});

test("palace centers follow the largest forward step from each home General", () => {
  const grid = compileClegBoard("rectB(9,12);");
  // E1–G3 and E12–C10 gain two ranks, more than the straight file edges.
  const board = { ...grid, edges: [...grid.edges, [4, 24], [83, 103]] as const };
  const options = { variant: "graph", opening: "xiangqi", checkAttackOnKing: false } as const;
  const rules = chessRules({ ...options, board });
  assert.deepEqual(rules.resolved.palaceCenters, ["G3", "C10"]);
  for (const home of [4, 103]) assert.equal(rules.view(rules.initial).pieces[home]?.kind, "general");
  const shared = chessRules({ ...options, board: compileClegBoard("cublatB(3,3,3);") });
  assert.deepEqual(shared.resolved.palaceCenters, ["V14", "V14"]);
  const restored = chessRules(shared.resolved);
  assert.deepEqual(restored.view(restored.initial), shared.view(shared.initial));
});

test("palace steps, river crossing and the flying General use the position on the board", () => {
  const targets = (position: string, cell: string) => {
    const rules = chessRules({ ...xiangqiBoard, fen: position + " w - - 0 1" });
    const sites = rules.board.vertices;
    const from = sites.findIndex(v => v.label === cell);
    return rules.input(rules.initial).inspect([from]).vertices.map(i => sites[i].label).sort();
  };
  const blocked = "4g4/9/9/9/4S4/9/9/9/9/3AG4";
  assert.deepEqual(targets(blocked, "d1"), ["e2"]);
  assert.deepEqual(targets(blocked, "e6"), ["e7"], "sideways moves would expose the Generals");
  assert.deepEqual(targets("4g4/9/9/9/4S4/9/9/9/9/3G5", "e6"), ["d6", "e7", "f6"]);
  assert.deepEqual(targets("4g4/9/9/9/9/4S4/9/9/9/3G5", "e5"), ["e6"]);
  assert.deepEqual(targets("4g4/9/9/9/9/9/9/9/9/3G5", "d1"), ["d2"]);
  const facing = { ...xiangqiBoard, fen: "4g4/9/9/9/9/9/9/9/9/4G4 w - - 0 1" };
  assert.throws(() => chessRules(facing), /cannot be in check/);
  const game = openGame({ ...facing, checkAttackOnKing: false });
  const end = game.branch(0, [4, 85, game.actions(0).finish]);
  assert.equal(game.view(end).result?.reason, "General captured");
});

test("mixed armies use one protected piece per side and preserve custom palace centers", () => {
  const board = compileClegBoard("cublatB(3,6,2);");
  const config = { game: "chess", variant: "graph", board, position: "w GV2 AV1 kV18" } as const;
  assert.throws(() => chessRules(config), /palace/);
  const opening = openGame({ ...config, palaceCenters: ["V5", "V14"] });
  assert.deepEqual(openGame(opening.config).actions(0, [0]).vertices, [4]);
  assert.throws(() => chessRules({ fen: "7k/8/8/8/8/8/8/3KG3 w - - 0 1" }), /exactly one/);
  assert.throws(() => chessRules({ fen: "7k/8/8/8/8/8/8/4G2R w K - 0 1" }), /Castling/);
});
