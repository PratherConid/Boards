import assert from "node:assert/strict";
import test from "node:test";
import { GameTree } from "../src/core/game-tree.js";
import { option, pass, vertices } from "../src/core/move.js";
import { rectangularBoard } from "../src/core/topologies.js";
import { advanceChess, legalChessMoves } from "../src/games/chess/movement.js";
import { parseFen, parseSquare, startFen, type ChessBoard } from "../src/games/chess/position.js";
import { chessRules } from "../src/games/chess/rules.js";
import { MatchSession } from "../src/match/session.js";
import { standardGo, type GoConfig } from "../src/games/go/config.js";
import { placeStone } from "../src/games/go/move.js";
import { goRules } from "../src/games/go/rules.js";
import { addGoSeat, addGoStone, removeGoSeat, removeGoStone } from "../src/games/go/setup-options.js";

const square = (label: string) => parseSquare(label)!;
const chessMove = (from: string, to: string) => ({ fields: { squares: vertices(square(from), square(to)) } });

test("actions, structured moves and replay each validate a Chess move once", t => {
  const rules = chessRules();
  const decode = t.mock.method(rules.input, "decode");
  const validate = t.mock.method(rules.input, "validate");
  const tree = new GameTree(rules);
  const head = tree.branch(0, [12, 28, tree.actions(0).finish]);
  assert.equal(tree.describe(head).label, "e4");
  assert.equal(decode.mock.callCount(), 1);
  assert.equal(validate.mock.callCount(), 0);
  const direct = new GameTree(rules);
  direct.branch(0, chessMove("e2", "e4"));
  assert.equal(validate.mock.callCount(), 1);
  assert.deepEqual(direct.record(), tree.record());
  const restored = new GameTree(rules, tree.record());
  assert.equal(validate.mock.callCount(), 2);
  assert.equal(decode.mock.callCount(), 1);
  assert.deepEqual(restored.history(), tree.history());
});

test("repeating a move follows its recorded chance outcome in review and after a rewind", () => {
  const session = new MatchSession({ game: "quantum-go", size: 3, maxWorlds: 1 }, "Quantum Go");
  const finish = session.game.actions(0).finish;
  const measured = session.submit(0, [0, 1, finish]);
  assert.equal(session.game.record().nodes.at(-1)?.event.kind, "chance");
  const live = session.submit(session.revision, [finish]);
  const snapshot = session.snapshot();

  const pending = session.game.describe(measured).parent!;
  assert.throws(() => session.rewind(session.revision, pending), /playable position/);
  assert.deepEqual(session.snapshot(), snapshot);
  assert.equal(session.variation(0, [1, 0, finish]), measured);
  assert.deepEqual(session.snapshot(), snapshot);
  assert.equal(session.head, live);

  session.rewind(session.revision, 0);
  assert.equal(session.submit(session.revision, [1, 0, finish]), measured);
  assert.deepEqual(session.game.record(), snapshot.tree);
});

test("full snapshots synchronize only against a matching resolved game definition", () => {
  const dimensions = { width: 8, height: 8 };
  const session = new MatchSession({ game: "othello", dimensions }, "Othello");
  dimensions.height = 9;
  const snapshot = session.snapshot();
  assert.ok(session.synchronize(snapshot));
  assert.equal(session.synchronize({ ...snapshot, config: { game: "othello" } }), false);
  assert.deepEqual(session.config, { game: "othello", dimensions: { width: 8, height: 8 } });
  assert.ok(Object.isFrozen(session.config));

  const rectangle = new MatchSession({ game: "othello", dimensions: { width: 5, height: 9 } }, session.title);
  rectangle.submit(0, [27, rectangle.game.actions(0).finish]);
  assert.equal(session.synchronize(rectangle.snapshot()), false);
  assert.equal(session.head, 0);
  assert.equal(session.revision, 0);
  assert.equal(session.game.info.board.vertices.length, 64);
});

function perft(position: ChessBoard, depth: number): number {
  if (depth === 0) return 1;
  return legalChessMoves(position).reduce((sum, move) => sum + perft(advanceChess(position, move), depth - 1), 0);
}

test("rewinding a finished timed game resumes the restored turn with its remaining time", () => {
  const session = new MatchSession({ game: "chess" }, "Timed Chess", undefined, { initialMs: 10_000, incrementMs: 1_000 });
  session.startClock(1_000);
  const e4 = session.submit(session.revision, chessMove("e2", "e4"), 2_500);
  session.agreeDraw(session.revision, 3_000);
  assert.equal(session.deadline, null);
  session.rewind(session.revision, e4, 50_000);
  assert.deepEqual(session.clock?.running, { seat: 1, since: 50_000 });
  assert.equal(session.deadline, 59_500);
  session.submit(session.revision, chessMove("e7", "e5"), 52_000);
  assert.deepEqual(session.clock?.remainingMs, [9_500, 8_500]);
  assert.deepEqual(session.clock?.running, { seat: 0, since: 52_000 });
});

test("a submission at the deadline records a timeout and a bare-king draw", () => {
  const session = new MatchSession(
    { game: "chess", fen: "4k3/8/8/8/8/8/Q7/4K3 w - - 0 1" }, "Timed Chess", undefined,
    { initialMs: 2_000, incrementMs: 1_000 },
  );
  session.startClock(100);
  const finish = session.game.actions(0).finish;
  const node = session.submit(0, [8, 16, finish], 2_100);
  assert.deepEqual(session.game.view(node).result, { kind: "timeout", winners: [], reason: "Time expired against a bare king" });
  assert.equal(session.game.view(node).ply, 0);
  assert.deepEqual(session.clock?.remainingMs, [0, 2_000]);
  const saved = session.snapshot();
  assert.throws(() => new MatchSession(saved.config, saved.title, { ...saved, rulesVersion: 2 }), /unsupported rules version/);
  const replay = new MatchSession(saved.config, saved.title, saved);
  assert.deepEqual(replay.game.view(replay.head), session.game.view(node));
  assert.equal(replay.startClock(3_000), false);
  for (const [piece, winners] of [["n", []], ["r", [1]]] as const) {
    const position = new GameTree(chessRules(`4k2${piece}/8/8/8/8/8/Q7/4K3 w - - 0 1`));
    assert.deepEqual(position.view(position.timeout(0, 0)).result?.winners, winners);
    assert.deepEqual(position.view(position.resign(0, 0)).result?.winners, winners);
  }
  const forcedCapture = new GameTree(chessRules("8/8/7R/8/8/8/r1k5/K7 w - - 0 1"));
  assert.deepEqual(forcedCapture.view(forcedCapture.timeout(0, 0)).result?.winners, []);

  const replica = new MatchSession(saved.config, saved.title);
  const badClock = { ...saved.clock!, running: { seat: 0, since: 100 } };
  assert.throws(() => replica.synchronizeAfter({ ...saved, clock: badClock }, 0, saved.tree.nodes), /different turn/);
  assert.equal(replica.game.size, 1);
  assert.equal(replica.revision, 0);
  assert.ok(replica.synchronize(saved));
  assert.deepEqual(replica.snapshot(), saved);
});

test("chess generates standard opening and castling-rich reference move counts", () => {
  assert.equal(perft(parseFen(startFen), 3), 8902);
  assert.equal(perft(parseFen("r3k2r/p1ppqpb1/bn2pnp1/3PN3/1p2P3/2N2Q1p/PPPBBPPP/R3K2R w KQkq - 0 1"), 2), 2039);
});

test("Chess Finish waits for promotion and branches replay independently", () => {
  const rules = chessRules("4k3/P7/8/8/8/8/8/4K3 w - - 0 1");
  const tree = new GameTree(rules);
  const from = square("a7");
  const to = square("a8");
  assert.deepEqual(tree.actions(0, [from, to]).options.map(option => option.id), ["queen", "rook", "bishop", "knight"]);
  assert.throws(() => tree.branch(0, [from, to, tree.actions(0).finish]), /incomplete/);
  const queen = tree.branch(0, { fields: { squares: vertices(from, to), promotion: option("queen") } });
  const knight = tree.branch(0, [...tree.encode(0, { fields: { squares: vertices(from, to), promotion: option("knight") } })]);
  const saved = new GameTree(rules, JSON.parse(JSON.stringify(tree.record())));
  assert.deepEqual(saved.describe(0).children, [queen, knight]);
  assert.equal(saved.view(queen).pieces[to]?.kind, "queen");
  assert.equal(saved.view(knight).pieces[to]?.kind, "knight");
});

test("chess replay separates repetition history and recognizes terminal results", () => {
  const tree = new GameTree(chessRules());
  const cycle = [["g1", "f3"], ["g8", "f6"], ["f3", "g1"], ["f6", "g8"]];
  const end = [...cycle, ...cycle].reduce((node, [from, to]) => tree.branch(node, chessMove(from, to)), 0);
  assert.equal(tree.actions(end).options[0]?.id, "claim-draw");
  assert.equal(tree.actions(0).options.length, 0);
  const drawn = tree.branch(end, { fields: { command: option("claim-draw") } });
  assert.deepEqual(tree.view(drawn).result, { kind: "claim", winners: [], reason: "Draw claimed" });
  const mate = [["f2", "f3"], ["e7", "e5"], ["g2", "g4"], ["d8", "h4"]]
    .reduce((node, [from, to]) => tree.branch(node, chessMove(from, to)), 0);
  assert.deepEqual(tree.view(mate).result, { kind: "checkmate", winners: [1], reason: "Checkmate" });
  const dead = new GameTree(chessRules("8/8/8/8/8/8/r1k5/K7 w - - 0 1"));
  assert.deepEqual(dead.view(0).result, { kind: "dead-position", winners: [], reason: "Dead position" });
  const pawnWall = new GameTree(chessRules("4k3/8/8/p1p1p1p1/P1P1P1P1/8/8/4K3 w - - 0 1"));
  assert.deepEqual(pawnWall.view(0).result, { kind: "dead-position", winners: [], reason: "Dead position" });
  const openFile = new GameTree(chessRules("4k3/8/8/p1p1p3/P1P1P1P1/8/8/4K3 w - - 0 1"));
  assert.equal(openFile.view(0).result, null);
});

test("Go supports multiple offered colors, placement caps, forced pass, and scoring", () => {
  const config: GoConfig = {
    ...standardGo(2), komi: [0, 0], forcedPassOnly: true, globalLimits: [1, 0],
    turns: [{ player: 0, stones: [1, 2] }, { player: 1, stones: [2] }],
  };
  const tree = new GameTree(goRules(config));
  assert.equal(tree.actions(0).canFinish, false);
  assert.equal(tree.actions(0, [0]).options.length, 0, "only the color within its placement limit is offered");
  const played = tree.branch(0, tree.encode(0, placeStone(0, 1)));
  const once = tree.branch(played, pass);
  assert.deepEqual(tree.view(tree.branch(once, pass)).result, { kind: "passes", winners: [0], reason: "All turns passed" });
  const alternate = new GameTree(goRules({ ...config, globalLimits: [null, null] }));
  assert.equal(alternate.actions(0, [0]).options.length, 2);
});

test("editing Go setup remaps scheduled seats, colors, placement caps, and initial stones", () => {
  const board = rectangularBoard(3, 3);
  const extended = addGoStone(addGoSeat(standardGo(3, board)), "#438670");
  const afterColor = removeGoStone({
    ...extended, turns: [...extended.turns, { player: 2, stones: [2, 3], protected: [3] }],
    stoneOwners: [[0], [1], [2]], setup: [1, 0, 2, 0, 0, 0, 3, 0, 0], globalLimits: [1, 2, 3],
  }, 1);
  const afterSeat = removeGoSeat(afterColor, 1);
  assert.deepEqual(afterSeat.stoneOwners, [[0], [1]]);
  assert.deepEqual(afterSeat.globalLimits, [1, 3]);
  assert.deepEqual(afterSeat.turns[1], { player: 1, stones: [2], protected: [2], friendly: undefined });
  const tree = new GameTree(goRules({ ...afterSeat, board }));
  assert.equal(tree.view(0).pieces[2], null);
  assert.equal(tree.view(0).pieces[6]?.color, 1);
});

test("Goes superko checks the turn slot and rewinding retains resignations", () => {
  const setup = Array<number>(25).fill(0);
  for (const vertex of [12, 8, 18, 14]) setup[vertex] = 1;
  for (const vertex of [7, 17, 11]) setup[vertex] = 2;
  const { vertices: grid, edges } = rectangularBoard(5, 5);
  const board = { vertices: grid.map(({ label }) => ({ label })), edges };
  const config: GoConfig = {
    ...standardGo(5, board), setup,
    turns: [{ player: 1, stones: [2] }, { player: 0, stones: [1] }, { player: 1, stones: [2] }],
  };
  for (const koRule of ["simple", "positional", "situational"] as const) {
    const tree = new GameTree(goRules({ ...config, koRule }));
    const captured = tree.branch(0, placeStone(13, 2));
    assert.equal(tree.actions(captured).vertices.includes(12), koRule === "situational");
  }
  const multiplayer = {
    ...standardGo(3), seats: ["First", "Second", "Third"], komi: [0, 0, 0],
    turns: [{ player: 0, stones: [1] }, { player: 1, stones: [2] }, { player: 2, stones: [1] }],
  };
  const tree = new GameTree(goRules(multiplayer));
  const played = tree.branch(0, placeStone(0, 1));
  const resigned = tree.resign(played, 0);
  const rewound = tree.rewind(resigned, 0);
  assert.deepEqual(tree.view(rewound).resigned, [0]);
  assert.equal(tree.view(rewound).actor, 1);
  assert.equal(tree.view(rewound).ply, 1, "the resigned seat passed automatically");
  assert.equal(tree.view(played).pieces[0]?.color, 0, "the original line is still available");
  const restored = new GameTree(goRules(multiplayer), JSON.parse(JSON.stringify(tree.record())));
  assert.deepEqual(restored.view(rewound), tree.view(rewound));
});
