import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { isDeepStrictEqual } from "node:util";
import { GameTree } from "../src/core/game-tree.js";
import { option, pass, vertices } from "../src/core/move.js";
import { gridBoard } from "../src/engine/graph.js";
import { parseSquare } from "../src/games/chess/position.js";
import { chessRules } from "../src/games/chess/rules.js";
import { MatchSession } from "../src/match/session.js";
import { areaScoring, goBoard, standardGo, standardGoOptions, standardScoring, type GoConfig } from "../src/games/go/config.js";
import { placeStone } from "../src/games/go/move.js";
import { goRulePresets, presetOwners } from "../src/games/go/presets.js";
import { colorScoring, generateScoring, type ScoringMethod } from "../src/games/go/scoring.js";
import { goRules } from "../src/games/go/rules.js";
import { addGoStone, removeGoStone, resizeGoSeats } from "../src/games/go/setup-options.js";

const square = (label: string) => parseSquare(label)!;
const chessMove = (from: string, to: string) => ({ fields: { squares: vertices(square(from), square(to)) } });

test("actions, structured moves and replay each validate a Chess move once", t => {
  const rules = chessRules();
  const input = rules.input(rules.initial);
  t.mock.method(rules, "input", () => input);
  const decode = t.mock.method(input, "decode");
  const validate = t.mock.method(input, "validate");
  const tree = new GameTree(rules);
  const head = tree.branch(0, [12, 28, tree.actions(0).finish]);
  assert.equal(tree.describe(head).label, "e4");
  assert.equal(decode.mock.callCount(), 1);
  assert.equal(validate.mock.callCount(), 0);
  const direct = new GameTree(rules);
  direct.branch(0, chessMove("e2", "e4"));
  assert.equal(validate.mock.callCount(), 1);
  assert.deepEqual(direct.record(), tree.record());
  const apply = t.mock.method(rules, "apply");
  const restored = new GameTree(rules, tree.record());
  assert.equal(apply.mock.callCount(), 1);
  assert.equal(validate.mock.callCount(), 1);
  assert.equal(decode.mock.callCount(), 1);
  assert.deepEqual(restored.history(), tree.history());
});

test("repeat play samples again and branches only at the first different chance outcome", t => {
  const session = new MatchSession({
    game: "quantum-go", board: gridBoard(3, 3), resolution: "random", touchAutocollapse: false,
  }, "Quantum Go");
  // Black always keeps 0. White keeps 1, then 3 twice, then 1 again after rewind.
  const draws = [0, 0, 0, 1, 0, 1, 0, 0];
  t.mock.method(globalThis.crypto, "getRandomValues", (values: Uint32Array) => {
    const draw = draws.shift();
    assert.ok(draw !== undefined, "unexpected random draw");
    return values.fill(draw);
  });
  const finish = session.game.actions(0).finish;
  const first = session.submit(0, [0, 8, finish]).node;
  const measured = session.submit(session.revision, [1, 3, finish]).node;
  assert.equal(session.game.record().nodes.at(-1)?.event.kind, "chance");
  const live = session.submit(session.revision, [finish]).node;
  const snapshot = session.snapshot();

  const pending = session.game.describe(measured).parent!;
  assert.throws(() => session.rewind(session.revision, pending), /playable position/);
  assert.deepEqual(session.snapshot(), snapshot);
  const size = session.game.size;
  const other = session.variation(first, [3, 1, finish]);
  assert.equal(session.game.size, size + 1);
  assert.deepEqual(session.game.describe(pending).children, [measured, other]);
  assert.equal(session.game.view(measured).pieces[1]?.color, 1);
  assert.equal(session.game.view(other).pieces[3]?.color, 1);
  const both = session.snapshot();
  assert.deepEqual(MatchSession.fromRecord(both).snapshot().tree, both.tree);
  assert.equal(session.variation(first, [1, 3, finish]), other);
  assert.deepEqual(session.snapshot(), both);
  assert.equal(session.head, live);

  session.rewind(session.revision, first);
  assert.equal(session.submit(session.revision, [3, 1, finish]).node, measured);
  assert.deepEqual(session.game.record(), both.tree);
  assert.deepEqual(draws, []);
  assert.deepEqual(MatchSession.restore(both).snapshot(), both);
});

test("full snapshots synchronize only against a matching resolved game definition", () => {
  const dimensions = { width: 8, height: 8 };
  const session = new MatchSession({ game: "othello", dimensions }, "Othello");
  dimensions.height = 9;
  const snapshot = session.snapshot();
  assert.ok(session.synchronize(snapshot));
  // @ts-expect-error A request without dimensions is invalid in a resolved snapshot.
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

test("rewinding a finished timed game resumes the restored turn with its remaining time", () => {
  const session = new MatchSession({ game: "chess" }, "Timed Chess", undefined, { initialMs: 10_000, incrementMs: 1_000 });
  session.startClock(1_000);
  const { kind, node: e4 } = session.submit(session.revision, chessMove("e2", "e4"), 2_500);
  assert.equal(kind, "move");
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
  const { kind, node } = session.submit(0, [8, 16, finish], 2_100);
  assert.equal(kind, "timeout");
  assert.deepEqual(session.game.view(node).result, { kind: "timeout", winners: [], reason: "Time expired against a bare king" });
  assert.equal(session.game.view(node).ply, 0);
  assert.deepEqual(session.clock?.remainingMs, [0, 2_000]);
  const saved = session.snapshot();
  assert.throws(() => new MatchSession(saved.config, saved.title, { ...saved, rulesVersion: 2 }), /unsupported rules version/);
  const replay = new MatchSession(saved.config, saved.title, saved);
  assert.deepEqual(replay.game.view(replay.head), session.game.view(node));
  assert.equal(replay.startClock(3_000), false);
  for (const [piece, winners] of [["n", []], ["r", [1]]] as const) {
    const position = new GameTree(chessRules({ fen: `4k2${piece}/8/8/8/8/8/Q7/4K3 w - - 0 1` }));
    assert.deepEqual(position.view(position.timeout(0, 0)).result?.winners, winners);
    assert.deepEqual(position.view(position.resign(0, 0)).result?.winners, winners);
  }
  const forcedCapture = new GameTree(chessRules({ fen: "8/8/7R/8/8/8/r1k5/K7 w - - 0 1" }));
  assert.deepEqual(forcedCapture.view(forcedCapture.timeout(0, 0)).result?.winners, []);

  const replica = new MatchSession(saved.config, saved.title);
  const badClock = { ...saved.clock!, running: { seat: 0, since: 100 } };
  assert.throws(() => replica.synchronizeAfter({ ...saved, clock: badClock }, 0, saved.tree.nodes), /different turn/);
  assert.equal(replica.game.size, 1);
  assert.equal(replica.revision, 0);
  assert.ok(replica.synchronize(saved));
  assert.deepEqual(replica.snapshot(), saved);
});

test("Chess Finish waits for promotion and branches replay independently", () => {
  const rules = chessRules({ fen: "4k3/P7/8/8/8/8/8/4K3 w - - 0 1" });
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

test("Chess counts quiet moves per player for declared claims, immediate claims and automatic draws", () => {
  assert.deepEqual(chessRules().resolved.drawLimits, { claim: 50, automatic: 75 });
  for (const drawLimits of [{ claim: 0 }, { automatic: 1.5 }]) {
    assert.throws(() => chessRules({ drawLimits }), /draw limits/);
  }
  const drawLimits = { claim: 1, automatic: 2 };
  const tree = new GameTree(chessRules({ drawLimits }));
  assert.equal(tree.actions(0).options.length, 0);
  const one = tree.branch(0, chessMove("g1", "f3"));
  const { action } = tree.actions(one).options.find(o => o.id === "claim-draw")!;
  const intended = tree.actions(one, [action]);
  assert.equal(intended.finishKind, null);
  assert.ok(intended.vertices.includes(square("g8")) && !intended.vertices.includes(square("e7")));
  const two = tree.branch(one, chessMove("g8", "f6"));
  assert.equal(tree.actions(two, [action]).finishKind, "move");
  const three = tree.branch(two, chessMove("b1", "c3"));
  assert.equal(tree.view(three).result, null);
  assert.equal(tree.view(tree.branch(three, chessMove("b8", "c6"))).result?.kind, "move-limit");
  const reset = tree.branch(three, chessMove("e7", "e5"));
  assert.equal(tree.view(reset).result, null);
  assert.equal(tree.actions(reset).options.length, 0);

  const fen = "7k/8/5KQ1/8/8/8/8/8 w - - 3 1";
  const mate = new GameTree(chessRules({ drawLimits, fen }));
  assert.equal(mate.view(mate.branch(0, chessMove("g6", "g7"))).result?.kind, "checkmate");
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
  const dead = new GameTree(chessRules({ fen: "8/8/8/8/8/8/r1k5/K7 w - - 0 1" }));
  assert.deepEqual(dead.view(0).result, { kind: "dead-position", winners: [], reason: "Dead position" });
  const pawnWall = new GameTree(chessRules({ fen: "4k3/8/8/p1p1p1p1/P1P1P1P1/8/8/4K3 w - - 0 1" }));
  assert.deepEqual(pawnWall.view(0).result, { kind: "dead-position", winners: [], reason: "Dead position" });
  const openFile = new GameTree(chessRules({ fen: "4k3/8/8/p1p1p3/P1P1P1P1/8/8/4K3 w - - 0 1" }));
  assert.equal(openFile.view(0).result, null);
});

test("Go supports multiple offered colors, placement caps, forced pass, and scoring", () => {
  const config: GoConfig = {
    ...standardGo(2), komi: [0, 0], forcedPassOnly: true, globalLimits: [1, 0],
    turns: [{ player: 0, stones: [1, 2] }, { player: 1, stones: [2] }],
  };
  const tree = new GameTree(goRules(config));
  assert.equal(tree.actions(0).finishKind, null);
  assert.equal(tree.actions(0, [0]).options.length, 0, "only the color within its placement limit is offered");
  const played = tree.branch(0, tree.encode(0, placeStone(0, 1)));
  const once = tree.branch(played, pass);
  assert.deepEqual(tree.view(tree.branch(once, pass)).result, { kind: "passes", winners: [0], reason: "All turns passed" });
  const alternate = new GameTree(goRules({ ...config, globalLimits: [null, null] }));
  assert.deepEqual(alternate.actions(0, [0]).options.map(option => option.label), ["1", "2"]);
});

function goPreset(name: string, method: ScoringMethod = "area") {
  const preset = goRulePresets[name];
  return generateScoring(preset.rules, presetOwners(preset), method);
}

test("mixed training uses the same stone owners and scoring methods as setup", () => {
  const run = JSON.parse(readFileSync("training/go-mixed-run.json", "utf8"));
  const methods = ["area", "territory", "stone", "territoryonly", "captureonly"];
  const presets = [
    "standard", "friend", "coin", "sabotago-3", "two-ply", "alt-two-ply",
    "four", "four-two-ply", "four-alt-two-ply",
  ];
  for (const rules of [run.sources.gameConfigGenerator.rules, run.gameConfigMatcher.rules]) {
    const seen = new Set<string>();
    for (const { turns, scoring } of rules.values) {
      assert.equal(scoring.type, "preset");
      assert.deepEqual(scoring.method.values, methods);
      for (const schedule of Array.isArray(turns) ? [turns] : turns.values) {
        const name = presets.find(key => isDeepStrictEqual(goRulePresets[key].rules.turns, schedule));
        assert.ok(name, `Unknown Go turn schedule ${JSON.stringify(schedule)}`);
        assert.deepEqual(scoring.owners, presetOwners(goRulePresets[name]), name);
        seen.add(name);
      }
    }
    assert.deepEqual(seen, new Set(presets));
  }
});

test("captures split among all other seats only when the actor owns the captured color", () => {
  assert.deepEqual(colorScoring("territory", [true, true, false]), {
    territory: [1, 1, 0], stones: [0, 0, 0],
    captures: [[0, 0.5, 0.5], [0.5, 0, 0.5], [0, 0, 1]],
  });
  assert.deepEqual(goPreset("coin", "captureonly").scoring[2].captures, [[1, 0], [0, 1]]);
  assert.deepEqual(colorScoring("captureonly", [true]).captures, [[0]]);
});

test("Go territory scoring awards prisoners to the opponent even if self-capture is enabled", () => {
  const opening = { ...goBoard("rectB(4, 1);"), setup: [1, 0, 2, 0] };
  const area = new GameTree(goRules({ ...goPreset("standard"), ...opening }));
  const config = { ...goPreset("standard", "territory"), ...opening };
  const territory = new GameTree(goRules(config));
  assert.deepEqual(area.view(0).scores, [1, 9.5]);
  assert.deepEqual(territory.view(0).scores, [0, 8.5]);
  assert.ok(!territory.actions(0).vertices.includes(1));

  const variant = new GameTree(goRules({ ...config, allowSuicide: true }));
  const after = variant.branch(0, placeStone(1, 1));
  // White has three points of territory, two prisoners and 7.5 komi.
  assert.deepEqual(variant.view(after).scores, [0, 12.5]);
});

test("Go counts territory separately from scoring and retains placements on the reviewed line", () => {
  const rules = goRules({
    ...standardGo(3, 1), scoring: standardScoring.stone, komi: [0, 0],
    globalLimits: [1, null], playerLimits: [[1, null], [null, 2]],
  });
  const tree = new GameTree(rules);
  const first = tree.branch(0, placeStone(0, 1));
  const capture = tree.branch(first, placeStone(1, 2));
  const separate = tree.branch(first, placeStone(2, 2));
  const replay = new GameTree(rules, tree.record());
  const taken = replay.view(capture);
  assert.equal(taken.game, "go");
  const setupFields = new Set(["rules", "settings", ...Object.keys(tree.config.rules)]);
  assert.deepEqual(Object.keys(taken).filter(key => setupFields.has(key)), [], "the view keeps setup data on the game");
  assert.deepEqual(taken.scores, [0, 1]);
  assert.deepEqual(taken.details.captures, [[0, 1], [0, 0]]);
  assert.deepEqual(taken.details.counts, [{ stones: 0, territory: 0 }, { stones: 1, territory: 2 }]);
  assert.deepEqual(taken.details.territory, [2, 0, 2]);
  assert.deepEqual(taken.details.placements, [[1, 0], [0, 1]]);
  assert.deepEqual(taken.details.playable, [false, false]);
  const other = replay.view(separate);
  assert.equal(other.game, "go");
  assert.deepEqual(other.details.counts, [{ stones: 1, territory: 0 }, { stones: 1, territory: 0 }]);
  assert.deepEqual(other.details.territory, [0, 0, 0]);
  const before = replay.view(first);
  assert.equal(before.game, "go");
  assert.deepEqual(before.details.territory, [0, 1, 1]);
  assert.deepEqual(before.details.placements, [[1, 0], [0, 0]]);
  assert.deepEqual(before.details.totals, [1, 0]);
  assert.deepEqual(before.details.playable, [false, true]);
});

test("Three-player Protected Go lets two seats fill the eyes of a third seat's group", () => {
  const setup = Array<number>(15).fill(3);
  setup[6] = setup[8] = 0;
  const tree = new GameTree(goRules({ ...goPreset("three-protected"), ...goBoard("rectB(5, 3);"), setup }));
  const first = tree.branch(0, placeStone(6, 1));
  assert.equal(tree.view(first).pieces[6]?.color, 0, "the protected stone survives without liberties");
  const second = tree.branch(first, placeStone(8, 2));
  assert.equal(tree.view(second).pieces.some(piece => piece?.color === 2), false);
});

test("Two-ply and Alt Two-ply Go keep the same seat cycles and ownership with two or four colors", () => {
  const board = goBoard("rectB(3, 3);");
  const corners = [0, 2, 6, 8];
  for (const [name, seats, colors] of [
    ["two-ply", [0, 1, 1, 0], [1, 2, 2, 1]],
    ["alt-two-ply", [0, 0, 1, 1], [1, 1, 2, 2]],
    ["four-two-ply", [0, 1, 1, 0], [1, 2, 3, 4]],
    ["four-alt-two-ply", [0, 0, 1, 1], [1, 2, 3, 4]],
  ] as const) {
    const tree = new GameTree(goRules({ ...goPreset(name, "stone"), ...board }));
    const scores = [0, 0];
    let node = 0;
    for (const [i, seat] of seats.entries()) {
      assert.equal(tree.actor(node), seat, name);
      node = tree.branch(node, placeStone(corners[i], colors[i]));
      scores[seat]++;
      assert.deepEqual(tree.view(node).scores, scores, name);
    }
    assert.equal(tree.actor(node), seats[0], name);
  }
});

test("Four-color Protected Go protects each color for two plies across the turn cycle", () => {
  // On a single intersection, only protection can keep a stone alive.
  const tree = new GameTree(goRules({ ...goPreset("four-protected"), ...goBoard("rectB(1, 1);") }));
  let start = 0;
  for (let color = 1; color <= 4; color++) {
    if (color > 1) start = tree.branch(start, pass);
    assert.equal(tree.actor(start), (color - 1) % 2);
    const placed = tree.branch(start, placeStone(0, color));
    const next = tree.branch(placed, pass);
    assert.equal(tree.view(next).pieces[0]?.color, color - 1);
    assert.equal(tree.view(tree.branch(next, pass)).pieces[0], null);
  }
});

test("Limited-color Go shares the first color's budget across both seats", () => {
  const tree = new GameTree(goRules({ ...goPreset("limited-color"), ...goBoard("rectB(3, 3);") }));
  const first = tree.branch(0, placeStone(0, 1));
  const second = tree.branch(first, placeStone(8, 1));
  assert.deepEqual(tree.actions(first, [4]).options.map(option => option.label), ["1", "2"]);
  assert.equal(tree.actions(second, [4]).finishKind, "move");
  assert.equal(tree.view(tree.branch(second, placeStone(4, 2))).pieces[4]?.color, 1);
});

test("Sabotago limits each seat's placements of the opposing color independently", () => {
  for (const limit of [3, 10]) {
    const rules = goPreset(`sabotago-${limit}`);
    const tree = new GameTree(goRules({ ...rules, ...goBoard("rectB(9, 9);") }));
    let node = 0;
    // Play from opposite corners so both colors stay legal in the center.
    for (let i = 0; i < limit; i++) {
      node = tree.branch(node, placeStone(i, 2));
      assert.equal(tree.actions(node, [40]).options.length, 2);
      node = tree.branch(node, placeStone(80 - i, 1));
    }
    for (const [at, color] of [[40, 1], [41, 2]]) {
      assert.equal(tree.actions(node, [at]).finishKind, "move");
      node = tree.branch(node, placeStone(at, color));
    }
  }
});

test("editing Go setup remaps scheduled seats, colors, placement caps, and initial stones", () => {
  const extended = addGoStone(resizeGoSeats(standardGoOptions(), 3), "#438670");
  assert.deepEqual(extended.komi, [0, 7.5, 0]);
  const afterColor = removeGoStone({
    ...extended, turns: [extended.turns[0], { player: 2, stones: [2, 3], protected: [3] }],
    scoring: [areaScoring([true, false, false]), areaScoring([false, true, false]),
      { ...areaScoring([false, true, true]), captures: [[1, -2, 3], [0.5, 0, 1], [0, 1, 1]] }],
    setup: [1, 0, 2, 0, 0, 0, 3, 0, 0], globalLimits: [1, 2, 3],
    playerLimits: [[1, 2, 3], [2, 2, 2], [3, null, 1]],
  }, 1);
  const afterSeat = resizeGoSeats(afterColor, 2);
  assert.deepEqual(afterSeat.scoring, [areaScoring([true, false]), { ...areaScoring([false, true]), captures: [[1, -2], [0.5, 0]] }]);
  assert.deepEqual(afterSeat.playerLimits, [[1, 2], [3, null]]);
  assert.deepEqual(afterSeat.globalLimits, [1, 3]);
  assert.deepEqual(afterSeat.turns[1], { player: 1, stones: [2], protected: [2], friendly: undefined });
  const tree = new GameTree(goRules({ ...afterSeat, ...goBoard("rectB(3, 3);") }));
  assert.equal(tree.view(0).pieces[2], null);
  assert.equal(tree.view(0).pieces[6]?.color, 1);
});

test("one Go seat can play both colors, score, or resign", () => {
  const options = {
    ...goBoard("rectB(3, 3);"), ...resizeGoSeats(standardGoOptions(), 1),
    scoring: [areaScoring([true]), areaScoring([true])],
  };
  for (const seatCount of [0, 1.5, -1]) assert.throws(() => goRules({ ...options, seatCount }), /positive integer/);
  const tree = new GameTree(goRules(options));
  assert.deepEqual(tree.info.seats, ["Seat 1"]);
  const black = tree.branch(0, placeStone(0, 1));
  assert.equal(tree.actor(black), 0);
  const white = tree.branch(black, placeStone(8, 2));
  const end = tree.view(tree.branch(tree.branch(white, pass), pass));
  assert.deepEqual(end.scores, [2]);
  assert.deepEqual(end.result?.winners, [0]);
  assert.equal(tree.view(tree.resign(white, 0)).result?.kind, "resignation");
});

test("Go superko checks the turn slot and rewinding retains resignations", () => {
  const setup = Array<number>(25).fill(0);
  for (const vertex of [12, 8, 18, 14]) setup[vertex] = 1;
  for (const vertex of [7, 17, 11]) setup[vertex] = 2;
  const config = { ...goPreset("asymmetric-two-ply"), ...goBoard("rectB(5, 5);"), setup };
  for (const koRule of ["simple", "positional", "situational"] as const) {
    const tree = new GameTree(goRules({ ...config, koRule }));
    const captured = tree.branch(0, placeStone(13, 2));
    assert.equal(tree.actions(captured).vertices.includes(12), koRule === "situational");
  }
  const multiplayer = {
    ...standardGo(3), seatCount: 3, komi: [0, 0, 0],
    scoring: [areaScoring([true, false, false]), areaScoring([false, true, false])],
    turns: [{ player: 0, stones: [1] }, { player: 1, stones: [2] }, { player: 2, stones: [1] }],
  };
  const tree = new GameTree(goRules(multiplayer));
  const played = tree.branch(0, placeStone(0, 1));
  const resigned = tree.resign(played, 0);
  const rewound = tree.rewind(resigned, 0);
  assert.deepEqual(tree.view(rewound).resigned, [0]);
  assert.equal(tree.view(rewound).actor, 1);
  assert.equal(tree.view(rewound).ply, 1, "the resigned seat passed automatically");
  const forced = tree.describe(rewound).parent!;
  assert.deepEqual(tree.status(forced), { kind: "forced", actor: 0, choice: { move: pass, label: "Pass", selections: [] } });
  assert.throws(() => tree.timeout(forced, 0), /running seat/);
  assert.throws(() => tree.synchronizeAfter(tree.size - 1,
    [{ parent: forced, event: { kind: "move", actor: 0, move: pass } }]), /automatic/);
  assert.equal(tree.view(played).pieces[0]?.color, 0, "the original line is still available");
  const restored = new GameTree(goRules(multiplayer), JSON.parse(JSON.stringify(tree.record())));
  assert.deepEqual(restored.view(rewound), tree.view(rewound));
});
