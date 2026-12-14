import assert from "node:assert/strict";
import test from "node:test";
import { compileClegBoard, selectClegFaces } from "../src/core/cleg/index.js";
import { GameTree } from "../src/core/game-tree.js";
import { rectangularDimensions } from "../src/core/grid.js";
import { vertex } from "../src/core/move.js";
import { chessDefaults, chessRules } from "../src/games/chess/rules.js";
import { canExportPgn } from "../src/games/chess/pgn-export.js";
import { parseSquare } from "../src/games/chess/position.js";
import { checkersRules } from "../src/games/checkers/rules.js";
import { gameRecordHeader, openGame, prepareGame, restoreGame } from "../src/games/catalog.js";
import { dotsDefaults } from "../src/games/dots/board.js";
import { dotsRules } from "../src/games/dots/rules.js";
import { gomokuRules } from "../src/games/gomoku/rules.js";
import { importGoesPreset } from "../src/games/go/goes-import.js";
import { convertGoes } from "../src/games/go/goes-record.js";
import { hexRules } from "../src/games/hex/rules.js";
import { othelloRules } from "../src/games/othello/rules.js";

test("checkers keeps a double jump in the draft and settles the full capture at Finish", () => {
  const setup = Array<number>(64).fill(0);
  setup[9] = 1;
  setup[18] = setup[36] = -1;
  const tree = new GameTree(checkersRules(setup));
  assert.deepEqual(tree.actions(0).vertices, [9]);
  const intermediate = tree.actions(0, [9, 27]);
  assert.deepEqual(intermediate.vertices, [45]);
  assert.equal(intermediate.canFinish, false);
  assert.equal(tree.preview(0, [9, 27])?.[27]?.color, 0);
  assert.equal(tree.view(0).pieces[18]?.color, 1, "the draft leaves the parent intact");
  const last = tree.branch(0, [9, 27, 45, intermediate.finish]);
  assert.deepEqual(tree.view(last).result, { kind: "no-moves", winners: [0], reason: "No legal moves" });
});

test("international draughts requires maximum capture and crowns only after the final landing", () => {
  const setup = Array<number>(100).fill(0);
  setup[73] = setup[20] = 1;
  setup[84] = setup[86] = setup[31] = -1;
  const tree = new GameTree(checkersRules(setup, 1, "international"));
  const options = tree.actions(0);
  assert.deepEqual(options.vertices, [73], "the other starting piece captures only once");
  assert.deepEqual(tree.actions(0, [73, 95]).vertices, [77], "the man can capture backwards after touching its promotion rank");
  const preview = tree.preview(0, [73, 95])!;
  assert.equal(preview[95]?.kind, "disc");
  assert.deepEqual(preview.flatMap((piece, id) => piece?.captureTarget ? [id] : []), [86]);
  const next = tree.branch(0, [73, 95, 77, options.finish]);
  assert.equal(tree.view(next).pieces[77]?.kind, "disc");
  assert.equal(tree.view(next).pieces[84], null);
  assert.equal(tree.view(next).pieces[86], null);

  const blockers = Array<number>(100).fill(0);
  blockers[44] = 2;
  blockers[33] = blockers[55] = -1;
  const flying = new GameTree(checkersRules(blockers, 1, "international"));
  assert.ok(flying.actions(0, [44]).vertices.includes(77));
  assert.deepEqual(flying.preview(0, [44])!.flatMap((piece, id) => piece?.captureTarget ? [id] : []), [33, 55]);
  assert.equal(flying.actions(0, [44, 77]).canFinish, true, "the jumped disc still blocks a return along that diagonal");
});

test("rectangular checkers balance the starting armies and use the last rank for promotion", () => {
  const rectangle = openGame({ game: "checkers", variant: "international", dimensions: { width: 7, height: 8 } });
  assert.deepEqual(rectangularDimensions(rectangle.info.board), [7, 8]);
  assert.deepEqual([0, 1].map(color => rectangle.view(0).pieces.filter(piece => piece?.color === color).length), [10, 10]);

  const dimensions = { width: 6, height: 10 };
  const setup = Array<number>(60).fill(0);
  setup[43] = 1;
  setup[50] = setup[52] = -1;
  const english = new GameTree(checkersRules(setup, 1, "english", dimensions));
  const next = english.branch(0, [43, 57, english.actions(0).finish]);
  assert.equal(english.view(next).pieces[57]?.kind, "king-disc");

  const international = new GameTree(checkersRules(setup, 1, "international", dimensions));
  const capture = international.actions(0, [43, 57]);
  assert.deepEqual(capture.vertices, [47]);
  const end = international.branch(0, [43, 57, 47, capture.finish]);
  assert.equal(international.view(end).pieces[47]?.kind, "disc");
});

test("Othello flips bracketed discs and records automatic passes", () => {
  const tree = new GameTree(othelloRules());
  assert.deepEqual(tree.actions(0).vertices, [19, 26, 37, 44]);
  let node = tree.branch(0, [26, tree.actions(0).finish]);
  assert.deepEqual(tree.view(node).scores, [4, 1]);
  for (let step = 0; !tree.view(node).result && step < 64; step++) {
    const actions = tree.actions(node);
    const move = [actions.vertices[0], actions.finish];
    const next = tree.branch(node, move);
    assert.equal(tree.branch(node, move), next, "the same move reuses any forced pass");
    node = next;
  }
  assert.equal(tree.view(node).result?.reason, "Neither player can move");
  assert.ok(tree.record().nodes.some(({ event }) => event.kind === "move" && event.automatic));
});

test("rectangular Othello can play and replay moves beyond the board width", () => {
  const config = { game: "othello", dimensions: { width: 5, height: 9 } } as const;
  const game = openGame(config);
  assert.deepEqual(game.actions(0).vertices, [11, 15, 23, 27]);
  const head = game.branch(0, [27, game.actions(0).finish]);
  const restored = restoreGame({ ...gameRecordHeader(game, config, "Tall Othello", head), tree: game.record() });
  assert.deepEqual(rectangularDimensions(restored.info.board), [5, 9]);
  assert.deepEqual(restored.view(head).scores, [4, 1]);
  assert.equal(restored.view(head).pieces[22]?.color, 0);
});

test("Gomoku preserves ordered Swap2 placements and distinguishes a five from an overline", () => {
  const swap = new GameTree(gomokuRules("swap2", 9));
  const finish = swap.actions(0).finish;
  assert.equal(swap.actions(0, [40, 40]).canFinish, false);
  const opening = swap.branch(0, [40, 41, 49, finish]);
  assert.deepEqual(swap.view(opening).pieces.slice(40, 42).map(piece => piece?.color), [0, 1]);
  const offer = swap.actions(opening).options.find(choice => choice.id === "extend")!.action;
  const extension = swap.branch(opening, [offer, 29, 30, finish]);
  const black = swap.actions(extension).options.find(choice => choice.id === "black")!.action;
  const chosen = swap.branch(extension, [black, finish]);
  assert.equal(swap.view(chosen).actor, 1);
  assert.deepEqual(swap.view(chosen).seatColors, [0, 1]);

  for (const variant of ["freestyle", "exact"] as const) {
    const tree = new GameTree(gomokuRules(variant, 9));
    const line = [0, 10, 1, 19, 2, 28, 4, 38, 5, 47, 3];
    const end = line.reduce((parent, at) => tree.branch(parent, { fields: { at: vertex(at) } }), 0);
    assert.equal(tree.view(end).result?.reason ?? null, variant === "freestyle" ? "5 in a row" : null);
  }
});

test("Gomoku validates the target and replays custom wins, including short Swap2 openings", () => {
  for (const winLength of [0, -1, 1.5, NaN, Infinity, "3", null]) {
    assert.throws(() => prepareGame({ game: "gomoku", winLength }), /positive integer/);
  }
  const { game, config } = prepareGame({ game: "gomoku", variant: "exact", size: 5, winLength: 3 });
  const head = [0, 1, 6, 2, 12].reduce((parent, at) => game.branch(parent, [at, game.actions(parent).finish]), 0);
  const replay = restoreGame({ ...gameRecordHeader(game, config, "Three", head), tree: game.record() });
  assert.deepEqual(replay.view(head).result, { kind: "goal", winners: [0], reason: "3 in a row" });

  const swap = openGame({ game: "gomoku", variant: "swap2", winLength: 2 });
  const finish = swap.actions(0).finish;
  const opening = swap.branch(0, [0, 15, 1, finish]);
  assert.equal(swap.view(opening).result, null);
  const black = swap.actions(opening).options.find(choice => choice.id === "black")!.action;
  assert.deepEqual(swap.view(swap.branch(opening, [black, finish])).result?.winners, [1]);
});

test("Hex and Gomoku accept positive widths beyond the old ranges and play at the far corner", () => {
  for (const game of ["hex", "gomoku"] as const) {
    for (const size of [1, 30, 31]) {
      const tree = openGame({ game, size });
      const last = size * size - 1;
      const child = tree.branch(0, [last, tree.actions(0).finish]);
      assert.equal(tree.view(child).pieces[last]?.color, 0);
      if (size === 1) assert.equal(tree.view(child).result?.kind, game === "hex" ? "goal" : "board-full");
    }
    for (const size of [0, -1, 1.5]) assert.throws(() => openGame({ game, size }), /positive integer/);
  }
  assert.throws(() => gomokuRules("swap2", 1), /three distinct/);
});

test("Hex assigns a winning connection to the seat that owns its color after a swap", () => {
  const tree = new GameTree(hexRules(3));
  const finish = tree.actions(0).finish;
  const first = tree.branch(0, [0, finish]);
  const swap = tree.actions(first).options.find(option => option.id === "swap")!.action;
  const swapped = tree.branch(first, [swap, finish]);
  assert.deepEqual(tree.view(swapped).seatColors, [1, 0]);
  assert.equal(tree.view(swapped).pieces[0]?.color, 0);
  assert.equal(tree.view(first).actor, 1);
  const end = [3, 1, 4, 2, 5].reduce((node, at) => tree.branch(node, [at, finish]), swapped);
  assert.deepEqual(tree.view(end).result, { kind: "goal", winners: [0], reason: "Connected opposite edges" });
  assert.deepEqual(tree.view(end).highlighted, [5, 4, 3]);
});

test("Dots and Boxes can claim two faces with one edge and grants the same player another turn", () => {
  const board = compileClegBoard("rectB(4, 2);");
  const tree = new GameTree(dotsRules({ board, faces: selectClegFaces(board, "(all quad)", 0) }));
  const finish = tree.actions(0).finish;
  const apply = (node: number, edge: number[]) => tree.branch(node, [...edge, finish]);
  const before = [[0, 1], [0, 4], [4, 5], [1, 2], [2, 6], [5, 6]].reduce(apply, 0);
  const shared = apply(before, [5, 1]);
  assert.deepEqual(tree.record().nodes.at(-1)?.event, {
    kind: "move", actor: 0, move: { fields: { edge: { kind: "vertices", ids: [1, 5] } } },
  });
  assert.equal(tree.view(shared).actor, 0);
  assert.deepEqual(tree.view(shared).scores, [2, 0]);
  assert.equal(tree.view(shared).decoration?.faces.length, 2);
  assert.deepEqual(tree.view(before).scores, [0, 0]);
  const end = [[2, 3], [3, 7], [6, 7]].reduce(apply, shared);
  assert.deepEqual(tree.view(end).result, { kind: "score", winners: [0], reason: "All edges claimed" });
});

test("Dots defaults persist the same graph and faces as browser setup", () => {
  const board = compileClegBoard(dotsDefaults.source, 42);
  const faces = selectClegFaces(board, dotsDefaults.selector, 42);
  const request = { game: "dots", board, faces };
  const { config } = prepareGame({ game: "dots" });
  assert.deepEqual(config, prepareGame(request).config);
  assert.equal(faces.length, 16);
  assert.throws(() => prepareGame({ ...request, columns: 4, rows: 4 }), /dimensions/);
  assert.throws(() => prepareGame({ game: "dots", faces }), /both/);
  assert.throws(() => prepareGame({ game: "dots", board }), /both/);
});

test("Dots and Boxes awards only the faces chosen by a Cleg selector", () => {
  const rectangle = compileClegBoard("rectB(3, 2);");
  assert.deepEqual(selectClegFaces(rectangle, "(all quad)", 0), [[0, 1, 4, 3], [1, 2, 5, 4]]);
  assert.throws(() => selectClegFaces(rectangle, "(all edge)", 0), /triangle or quad selector/);

  const board = compileClegBoard("triB(3);");
  const selector = "(rpkn 1 (all tri))", seed = 314;
  const faces = selectClegFaces(board, selector, seed);
  assert.equal(faces.length, 1);
  assert.equal(faces[0].length, 3);
  assert.deepEqual(selectClegFaces(board, selector, seed), faces);
  const config = { game: "dots", board, faces } as const;
  const tree = new GameTree(dotsRules(config));
  const finish = tree.actions(0).finish;
  const head = board.edges.reduce((node, edge) => tree.branch(node, [...edge, finish]), 0);
  const restored = restoreGame({ ...gameRecordHeader(tree, config, "Triangle game", head), tree: tree.record() });
  const end = restored.view(head);
  assert.equal(end.scores?.reduce((total, score) => total + score, 0), 1);
  assert.deepEqual(end.decoration?.faces.map(face => face.vertices), faces);
});

test("a Goes twisted-square preset and its recorded moves import", () => {
  const preset = {
    boardDescr: "twsqB(2, 2, 2);", numPlayers: 2, numStones: 2,
    turnList: [{ player: 1, stones: [1, 0] }, { player: 2, stones: [0, 1] }],
  };
  const rules = importGoesPreset(preset);
  assert.equal(rules.board.vertices.length, 16);
  assert.equal(rules.board.edges.length, 20);
  assert.equal(compileClegBoard("gtsqB(2, 2, 2);").vertices.length, 12);
  assert.equal(compileClegBoard("rectdB(5, 5, 2);").edges.length, 48);
  const saved = convertGoes({ config: preset, moves: [{ pos: 0, stone: 1 }], resigns: [[1, [2]]] }, "Sample");
  const restored = restoreGame(saved);
  assert.equal(restored.view(saved.head).pieces[0]?.color, 0);
  assert.deepEqual(restored.view(saved.head).result?.winners, [0]);
});

test("Chess without king safety lets bare kings move into attack and win by capture", () => {
  assert.equal(chessDefaults().checkAttackOnKing, true);
  const fen = "8/8/8/8/8/4k3/8/4K3 w - - 0 1";
  const { game, config } = prepareGame({ game: "chess", fen, checkAttackOnKing: false });
  assert.ok(config.game === "chess" && config.checkAttackOnKing === false);
  assert.equal(canExportPgn(config), false);
  const adjacent = game.branch(0, game.readNotation(0, "Ke2"));
  assert.equal(game.describe(adjacent).label, "Ke2");
  assert.equal(game.view(adjacent).notice, undefined);
  const end = game.branch(adjacent, game.readNotation(adjacent, "Kxe2"));
  assert.deepEqual(game.view(end).result, { kind: "king-capture", winners: [1], reason: "King captured" });
  assert.equal(game.actor(end), null);
  const saved = { ...gameRecordHeader(game, config, "King capture", end), tree: game.record() };
  const replay = restoreGame(JSON.parse(JSON.stringify(saved)));
  assert.deepEqual(replay.view(end), game.view(end));
});

test("Chess can start with the opposing king under attack and capture it on promotion", () => {
  const fen = "4k3/3P4/8/8/8/8/8/K7 w - - 0 1";
  assert.throws(() => chessRules({ fen }), /cannot be in check/);
  const game = new GameTree(chessRules({ fen, checkAttackOnKing: false }));
  const end = game.branch(0, game.readNotation(0, "dxe8=Q"));
  assert.deepEqual(game.view(end).result?.winners, [0]);
  assert.equal(game.view(end).pieces[parseSquare("e8")!]?.kind, "queen");
});

test("edited Chess programs read shared geometry, isolate helpers and survive branch replay", () => {
  const defaults = chessDefaults().programs;
  const programs = {
    move_independent: defaults.move_independent + "\nleap(A,T) :- straight(A,B,T).",
    knight: `
      slide(A,T) :- source(A), leap(A,T).
      attacks(A,T) :- slide(A,T).
      pseudoLegalMove(A,T) :- attacks(A,T), not occupied(T).
    `,
  };
  const { game, config } = prepareGame({ game: "chess", programs });
  assert.ok(config.game === "chess");
  assert.deepEqual(config.programs, { ...defaults, ...programs });
  assert.equal(canExportPgn(config), false);
  const { finish } = game.actions(0);
  assert.deepEqual(game.actions(0, [1]).vertices, [17], "b1 can jump over b2 to b3");
  const next = game.branch(0, [1, 17, finish]);
  assert.deepEqual(game.actions(next, [57]).vertices, [41], "Black uses the same rule");
  game.branch(0, [6, 22, finish]);
  const saved = { ...gameRecordHeader(game, config, "Jumpers", next), tree: game.record() };
  const replay = restoreGame(JSON.parse(JSON.stringify(saved)));
  assert.deepEqual(replay.history(), game.history());
  assert.deepEqual(replay.actions(next, [57]), game.actions(next, [57]));
  assert.ok(!chessRules().input.inspect(0, [1]).vertices.includes(17));
});

test("Chess rejects position facts in Move Independent and invalid piece outputs", () => {
  assert.throws(() => chessRules({ programs: { move_independent: "free(A) :- empty(A)." } }), /Move Independent program.*empty/);
  assert.throws(() => chessRules({ programs: { rook: "attacks(A,T) :- source(A), cell(T)." } }), /rook program.*pseudoLegalMove/);
  assert.throws(() => chessRules({ programs: {
    pawn: "attacks(A,A) :- source(A). pseudoLegalMove(A,999) :- source(A).",
  } }), /pawn program.*outside/);
});

test("ordinary chess centers both armies in rank order when eight pieces span multiple ranks", () => {
  // Including ties gives each side two ranks of five. Skip the first and last sites of the ten.
  const rules = chessRules({ variant: "rectangular", dimensions: { width: 5, height: 8 } });
  assert.equal(rules.resolved.fen, "kbnrp/prnbq/1pppp/5/5/PPPP1/KBNRP/PRNBQ w - - 0 1");
});

test("ordinary chess adds pawns beside the rooks on wide boards and preserves standard castling", () => {
  assert.equal(chessRules().resolved.fen, "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1");
  // With one spare file, White leaves i1 to a pawn and Black leaves a8 to a pawn.
  const odd = chessRules({ variant: "rectangular", dimensions: { width: 9, height: 8 } });
  assert.equal(odd.resolved.fen, "prnbqkbnr/1pppppppp/9/9/9/9/PPPPPPPP1/RNBQKBNRP w - - 0 1");
  for (const variant of ["rectangular", "cylinder"] as const) {
    const rules = chessRules({ variant, dimensions: { width: 10, height: 10 } });
    assert.equal(rules.resolved.fen, "prnbqkbnrp/1pppppppp1/10/10/10/10/10/10/1PPPPPPPP1/PRNBQKBNRP w - - 0 1");
    assert.deepEqual(chessRules(rules.resolved).view(0), rules.view(0));
  }
});

test("experimental rectangular chess uses board dimensions for FEN, movement, and promotion", () => {
  const dimensions = { width: 27, height: 8 };
  const ep = chessRules({ variant: "rectangular", dimensions, fen: "k26/27/27/25Pp/27/27/27/K26 w - aa6 0 1" });
  assert.ok(ep.input.inspect(0, [parseSquare("z5", dimensions)!]).vertices.includes(parseSquare("aa6", dimensions)!));
  const tall = { width: 8, height: 10 };
  const tree = new GameTree(chessRules({ variant: "rectangular", dimensions: tall, fen: "8/P7/4k3/8/8/8/8/8/8/4K3 w - - 0 1" }));
  const from = parseSquare("a9", tall)!;
  const to = parseSquare("a10", tall)!;
  const choices = tree.actions(0, [from, to]);
  assert.equal(choices.options[0].action, 80);
  assert.equal(tree.view(tree.branch(0, [from, to, choices.options[0].action, choices.finish])).pieces[to]?.kind, "queen");
});

test("Cylinder Chess ray paths and en passant cross the joined outside files", () => {
  const cylinder = { variant: "cylinder", dimensions: { width: 8, height: 8 } } as const;
  const fen = "4k3/8/8/8/8/8/RP6/4K3 w - - 0 1";
  const rook = parseSquare("a2")!;
  const wrap = parseSquare("h2")!;
  const flat = new GameTree(chessRules({ fen })).actions(0, [rook]).vertices;
  const wrapped = new GameTree(chessRules({ ...cylinder, fen })).actions(0, [rook]).vertices;
  assert.ok(!flat.includes(wrap) && wrapped.includes(wrap));
  assert.equal(new Set(wrapped).size, wrapped.length);
  const tree = new GameTree(chessRules({ ...cylinder, fen: "4k3/8/8/P6p/8/8/8/4K3 w - h6 0 2" }));
  const { edges, neighbors } = tree.info.board;
  assert.equal(edges.length, 120);
  assert.deepEqual(neighbors[parseSquare("a1")!], ["b1", "h1", "a2"].map(label => parseSquare(label)));
  assert.equal(compileClegBoard("torusB(8, 8);").edges.length, 128);
  const capture = tree.branch(0, [parseSquare("a5")!, parseSquare("h6")!, tree.actions(0).finish]);
  assert.equal(tree.view(capture).pieces[parseSquare("h5")!], null);
  assert.equal(tree.view(capture).pieces[parseSquare("h6")!]?.kind, "pawn");
});

test("Chess960 casts by selecting the rook, even when the king stays in place", () => {
  const opening = { variant: "chess960" } as const;
  assert.equal(chessRules({ ...opening, number: 518 }).resolved.fen, "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w HAha - 0 1");
  for (const [backRank, file] of [["5KR1", "G"], ["6KR", "H"]]) {
    const fen = `4k3/8/8/8/8/8/8/${backRank} w ${file} - 0 1`;
    assert.equal(chessRules({ ...opening, fen }).resolved.fen, fen);
    const tree = new GameTree(chessRules({ ...opening, fen }));
    const king = backRank.startsWith("5") ? 5 : 6;
    const rook = king + 1;
    const next = tree.branch(0, [king, rook, tree.actions(0).finish]);
    assert.equal(tree.view(next).pieces[6]?.kind, "king");
    assert.equal(tree.view(next).pieces[5]?.kind, "rook");
    assert.equal(tree.describe(next).label, "O-O");
  }
  const shielded = new GameTree(chessRules({ ...opening, fen: "4k3/8/8/8/8/8/8/rRK5 w B - 0 1" }));
  assert.ok(!shielded.actions(0, [2]).vertices.includes(1), "moving a shielding rook would leave the king in check");
});

test("Hexagonal Chess supports Gliński's opening and published short checkmate as a custom position", () => {
  const position = `w
    Pb1 Rc1 Pc2 Nd1 Pd3 Qe1 Pe4 Bf1 Bf2 Bf3 Pf5 Kg1 Pg4 Nh1 Ph3 Ri1 Pi2 Pk1
    pb7 pc7 rc8 pd7 nd9 pe7 qe10 pf7 bf9 bf10 bf11 pg7 kg10 ph7 nh9 pi7 ri8 pk7`;
  const rules = chessRules({ variant: "hexagonal", size: 6, position });
  assert.equal(rules.resolved.variant, "hexagonal");
  assert.ok(!("dimensions" in rules.resolved));
  assert.throws(() => prepareGame({ ...rules.resolved, dimensions: { width: 8, height: 8 } }), /dimensions/);
  const tree = new GameTree(rules);
  const squares = tree.info.board.vertices.map(vertex => vertex.label);
  const id = (label: string) => squares.indexOf(label);
  const finish = tree.actions(0).finish;
  const advance = (node: number, [from, to]: string[]) => tree.branch(node, [id(from), id(to), finish]);
  assert.equal(squares.length, 91);
  assert.equal(tree.actions(0).vertices.reduce((count, from) => count + tree.actions(0, [from]).vertices.length, 0), 51);
  const mate = [["e1", "c3"], ["e10", "c6"], ["b1", "b2"], ["b7", "b6"], ["f3", "b1"], ["e7", "e6"], ["c3", "f9"]];
  assert.deepEqual(tree.view(mate.reduce(advance, 0)).result, { kind: "checkmate", winners: [0], reason: "Checkmate" });
  const passant = [["b1", "b3"], ["k7", "k6"], ["b3", "b4"], ["e7", "e6"], ["b4", "b5"], ["c7", "c5"], ["b5", "c6"]];
  const captured = tree.view(passant.reduce(advance, 0));
  assert.equal(captured.pieces[id("c5")], null);
  assert.equal(captured.pieces[id("c6")]?.kind, "pawn");
  const replay = restoreGame({ ...gameRecordHeader(tree, rules.resolved, "Hexagonal", 0), tree: tree.record() });
  assert.deepEqual(replay.history(), tree.history());
});
