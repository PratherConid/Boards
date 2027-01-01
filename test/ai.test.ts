import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { testCheckpoint } from "./ai-fixture.js";
import { engineOptions } from "../src/ai/options.js";
import { WorkerGame, nativeAgent, nativeAlgorithms } from "../src/ai/native.js";
import { AgentClient } from "../src/ai/client.js";
import { currentRoot, requestSearch } from "../src/match/engine.js";
import { engineMove, type Response, type SearchRequest } from "../src/ai/protocol.js";
import { parseCommand } from "../src/core/commands.js";
import { playPuct } from "../src/core/views.generated.js";
import { compileClegBoard } from "../src/core/cleg/index.js";
import { goBoard, standardGo, standardGoOptions } from "../src/games/go/config.js";
import { MatchSession } from "../src/match/session.js";

const mcts = () => nativeAlgorithms(new WorkerGame()).mcts;

function request(session: MatchSession, visits: number, draft: number[] = [], node = session.head) {
  const settings = { algorithm: "mcts", evaluator: session.game.info.evaluators[0].id, temperature: 0, visits } as const;
  return { ...requestSearch("test", session, node, settings, draft), seed: 12345 };
}

async function review(agent: ReturnType<typeof mcts>, task: SearchRequest<"mcts">) {
  const result = await agent.search(task);
  assert.ok(!("choice" in result));
  return result.evaluation;
}

async function play(agent: ReturnType<typeof mcts>, task: SearchRequest<"mcts">) {
  const result = await agent.search({ ...task, operation: "play" });
  assert.ok("choice" in result);
  return result;
}

test("checkpoint choices depend on the declared Cleg program across different board sizes", () => {
  const source = "rectB(randInt(3,4),4);";
  const start = (seed: number) => {
    const rules = { ...standardGoOptions(), ...goBoard(source, seed), komi: [0, 0] };
    return new MatchSession({ game: "go", rules }, "Rectangle");
  };
  const small = start(0), large = start(1);
  const { encoder, gameConfigMatcher } = JSON.parse(readFileSync("training/go-run.json", "utf8"));
  gameConfigMatcher.rules.scoring = standardGoOptions().scoring;
  const target = (...cleg: string[]) => ({ game: "go", rulesRevision: small.game.info.version, encoder,
    gameConfigMatcher: { rules: gameConfigMatcher.rules, board: { cleg } } });
  const graph = { name: "Graph", id: "graph", target: target(source) };
  const cnn = { ...graph, name: "CNN", id: "cnn" };
  const files = [graph, cnn, { ...graph, id: "other", target: target("rectB(3,4);", "rectB(4,4);") }];
  assert.deepEqual([small, large].map(s => s.game.info.board.vertices.length), [12, 16]);
  const a = engineOptions(small.game, files), b = engineOptions(large.game, files);
  assert.deepEqual(a.evaluators, b.evaluators);
  assert.deepEqual(a.evaluators.find(e => e.id === "neural")!.checkpoints.map(c => c.id), ["graph", "cnn"]);
});

test("Othello checks both axes of the ONNX matcher in discovery and when loading the network", async () => {
  const width = { kind: "oneOf", values: [6, 10] };
  const height = { kind: "range", min: 4, max: 8 };
  const checkpoint = testCheckpoint(0.1, "rectangles", 16, { dimensions: { width, height } });
  const agent = mcts();
  for (const [w, h, matches] of [[6, 4, true], [10, 8, true], [8, 6, false], [6, 10, false]] as const) {
    const session = new MatchSession({ game: "othello", dimensions: { width: w, height: h } }, "Othello");
    const entry = engineOptions(session.game, [checkpoint]).evaluators.find(e => e.id === "neural")!;
    assert.equal(entry.checkpoints.length, Number(matches));
    const task = request(session, 2);
    const result = agent.search({ ...task, checkpoint,
      settings: { ...task.settings, evaluator: entry.id, checkpointId: checkpoint.id } });
    if (matches) await result;
    else await assert.rejects(result, /does not match/);
  }
  assert.throws(() => testCheckpoint(0, "incomplete", 16, { dimensions: { width } }), /gameConfigMatcher/);
  assert.throws(() => testCheckpoint(0, "reversed", 16, { dimensions: { width, height: { ...height, min: 10 } } }), /height/);
});

test("search stays outside the recorded tree and returns complete legal moves in all games", async () => {
  const agent = mcts();
  const random = nativeAgent();
  for (const config of [
    { game: "othello", dimensions: { width: 6, height: 8 } }, { game: "go", rules: standardGo(5) },
    { game: "hex", size: 5 }, { game: "gomoku", size: 7 }, { game: "chess" }, { game: "dots" },
    { game: "amazons" }, { game: "checkers" }, { game: "quantum-go", board: compileClegBoard("rectB(4, 3);") },
  ] as const) {
    const session = new MatchSession(config, config.game);
    const { game } = session;
    const root = request(session, 12);
    const report = await review(agent, { ...root, includeOwnership: true });
    if (config.game === "go") {
      assert.equal(report.ownership?.samples, 12);
      assert.equal(report.ownership.points.length, game.info.board.vertices.length);
    } else if (config.game !== "quantum-go") assert.equal(report.ownership, undefined);
    if (config.game === "go" || config.game === "quantum-go") {
      assert.equal(game.info.searchControl, "scoreCenter");
      const searchUtility = { dynamicScoreFraction: 0.75, dynamicCenterZeroWeight: 0.2, dynamicCenterScale: 0.75 };
      const centered = await review(agent, { ...root, settings: { ...root.settings, search: { utility: searchUtility } } });
      assert.equal(centered.reusedVisits, 0);
      assert.equal(centered.visits, root.settings.visits);
      assert.equal(report.scores?.length, game.info.seats.length);
      for (const [seat, points] of report.scores.entries()) {
        const sum = report.actions.reduce((total, c) => total + c.visits * (c.scores?.[seat] ?? 0), 0);
        assert.ok(Math.abs(points - sum / report.visits) < 1e-6);
      }
    } else {
      assert.equal(game.info.searchControl, null);
      assert.equal(report.scores, undefined);
    }
    assert.equal(game.size, 1, config.game);
    assert.deepEqual(game.info.samplers, config.game === "go" ? ["random", "random-no-eye-fill"] : ["random"]);
    assert.ok(game.info.evaluators.every(e => !game.info.samplers.includes(e.id)));
    const sampled = await random.search({ ...root, settings: { algorithm: "random" } });
    assert.ok("choice" in sampled && game.actions(0, sampled.choice.selections).finishKind, config.game);
    const site = sampled.choice.selections.length > 1 ? sampled.choice.selections[0] : undefined;
    if (site !== undefined) {
      const task = requestSearch("test", session, 0, { algorithm: "random" }, [site]);
      const partial = await random.search(task);
      assert.ok("choice" in partial && partial.choice.selections.includes(site));
      assert.equal(game.actions(0, partial.choice.selections).finishKind, "move");
    }
    assert.equal(report.line[0].label, report.actions[0].label);
    assert.equal(report.line[0].actor, game.actor(0));
    const actions = game.actions(0);
    const legal = [...actions.vertices, ...actions.options.map(o => o.action)];
    if (actions.finishKind) legal.push(actions.finish);
    assert.deepEqual(new Set(report.actions.map(a => a.action)), new Set(legal), config.game);
    assert.equal(report.visits, 12);
    assert.equal(report.actions.reduce((n, c) => n + c.visits, 0), report.visits, config.game);
    assert.deepEqual(report.values.length, game.info.seats.length);
    assert.ok(report.values.every(v => v >= -1 && v <= 1));
    assert.ok(Math.abs(report.actions.reduce((p, a) => p + a.prior, 0) - 1) < 1e-5);
    assert.ok(report.actions.every(a => Boolean(a.values) === (a.visits > 0)));
    const result = await play(agent, root);
    assert.equal(result.evaluation?.visits, 12);
    assert.equal(result.evaluation.reusedVisits, 0);
    assert.ok(game.actions(0, result.choice.selections).finishKind, config.game);
    session.submit(0, result.choice.move);
    assert.equal(currentRoot(root.root, "test", session), false);
    assert.equal((await review(agent, request(session, 4))).values.length, game.info.seats.length);
  }
});

test("Random draws complete chess moves and honors a selected source", async () => {
  const game = new MatchSession({ game: "chess" }, "Chess");
  const agent = nativeAgent();
  const draw = async (prefix: number[], seed: number) => {
    const task = requestSearch("test", game, 0, { algorithm: "random" }, prefix);
    const report = await agent.search({ ...task, seed });
    assert.ok("choice" in report);
    assert.deepEqual(engineMove(report), report.choice.move);
    return report.choice.selections;
  };
  const moves = [];
  for (let seed = 0; seed < 160; seed++) moves.push(await draw([], seed));
  assert.equal(new Set(moves.map(m => m.join(","))).size, 20);
  const [source] = moves[0];
  assert.equal((await draw([source], 1))[0], source);
});

test("neural evaluation is repeatable and only reuses visits at the same root", async () => {
  const session = new MatchSession({ game: "othello" }, "Othello");
  const agent = mcts();
  const task = request(session, 64);
  assert.equal(task.settings.evaluator, "position-mobility");
  const search = (evaluator: string) => review(agent, { ...task, settings: { ...task.settings, evaluator } });
  const mobility = await search("mobility");
  const corners = await search("corners");
  assert.equal(corners.reusedVisits, 0);
  assert.notDeepEqual(corners.values, mobility.values);
  assert.equal((await search("corners")).reusedVisits, corners.visits);
  const tuned = { ...task, settings: { ...task.settings, evaluator: "corners", search: { puct: { ...playPuct, logGrowthBase: 2 } } } };
  assert.equal((await review(agent, tuned)).reusedVisits, 0);
  assert.equal((await review(agent, tuned)).reusedVisits, task.settings.visits);
  assert.equal((await search("corners")).reusedVisits, 0);
  const checkpoint = testCheckpoint();
  assert.throws(() => testCheckpoint(0.3, "bad-shape", 17), /ONNX shape/);
  const neural = (visits: number) => ({
    ...request(session, visits), settings: { ...task.settings, evaluator: "neural", checkpointId: checkpoint.id, visits }, checkpoint,
  });
  await assert.rejects(agent.search({ ...neural(8), checkpoint: undefined }), /model is unavailable/);
  await assert.rejects(agent.search({ ...neural(8), checkpoint: testCheckpoint(-0.3) }), /model changed/);
  const first = await review(agent, neural(64));
  assert.deepEqual(first, await review(mcts(), neural(64)));
  session.submit(0, engineMove(await play(agent, neural(64))));
  const next = neural(16);
  const reply = await review(agent, next);
  assert.equal(reply.reusedVisits, 0);
  assert.equal(reply.visits, 16);
  assert.equal(currentRoot(next.root, "test", session), true);
  session.rewind(1, 0);
  assert.equal(currentRoot(next.root, "test", session), false);
  assert.equal(currentRoot(task.root, "test", session), false);
  assert.deepEqual(await review(agent, neural(64)), first);
  assert.equal((await review(agent, request(session, 4))).reusedVisits, 0);
});

test("move temperature samples by visits and leaves the analysis intact", async () => {
  const session = new MatchSession({ game: "othello" }, "Sampling");
  const task = request(session, 24);
  const agent = mcts();
  const reviewOnly = await agent.search(task);
  assert.throws(() => engineMove(reviewOnly), /did not select/);
  const best = await play(agent, task);
  assert.deepEqual(best.choice.selections, [best.evaluation!.actions[0].action]);
  const picks = new Set<number>();
  for (let seed = 0; seed < 16; seed++) {
    const result = await play(agent, { ...task, seed, settings: { ...task.settings, temperature: 1 } });
    picks.add(Number(result.choice.selections[0]));
    assert.equal(result.evaluation!.visits, 24);
  }
  assert.ok(picks.size > 1);
  assert.deepEqual(parseCommand("em 4"), { kind: "ai", count: 4 });
  assert.deepEqual(parseCommand("ai 24 3"), { kind: "ai", visits: 24, count: 3 });
  for (const text of ["ai 10 0", "em 2.5", "temp -1", "temp Infinity"]) assert.throws(() => parseCommand(text));
});

test("a verified back-rank mate wins at the destination root", async () => {
  const session = new MatchSession({ game: "chess", fen: "6k1/5ppp/8/8/8/3Q4/6PP/6K1 w - - 0 1" }, "Mate");
  const queen = session.game.info.board.vertices.findIndex(v => v.label.toLowerCase() === "d3");
  const task = request(session, 64, [queen]);
  const result = await play(mcts(), { ...task, settings: { ...task.settings, evaluator: "material" } });
  assert.equal(result.evaluation!.actions[0].winsNow, true);
  assert.equal(result.choice.selections[0], queen);
  session.submit(0, result.choice.move);
  assert.equal(session.game.view(session.head).result?.kind, "checkmate");
});

test("a Quantum Go draft can finish or continue, and sampled collapses replay on the selected branch", async () => {
  const session = new MatchSession({ game: "quantum-go", board: compileClegBoard("rectB(3, 3);"),
    resolution: "random", touchAutocollapse: false }, "Groups");
  const agent = mcts();
  const task = request(session, 128, [8, 0]);
  const opening = await review(agent, task);
  assert.ok(opening.actions.some(p => p.action === 9 && p.visits));
  assert.ok(opening.actions.some(p => p.action !== 9 && p.visits));
  assert.equal((await review(agent, request(session, 4, [8, 0]))).reusedVisits, opening.visits);
  assert.equal((await review(agent, request(session, 4, [0, 8]))).reusedVisits, 0);
  const selected = await play(agent, task);
  // The completed group is canonicalized. The reviewed draft keeps its input order.
  assert.ok([8, 0].every(id => selected.choice.selections.includes(id)));
  assert.equal(currentRoot(task.root, "test", session, 0, [0, 8]), false);
  session.submit(0, [0, 8, 9]);
  const branch = session.head;
  const contact = request(session, 64, [1, 3, 6]);
  const one = await agent.search(contact);
  assert.ok("choice" in one && !one.evaluation, "only Finish is legal");
  session.submit(1, [1, 3, 6, 9]);
  const settled = request(session, 16);
  assert.ok(settled.line.some(e => e.kind === "chance"));
  assert.equal((await review(agent, settled)).reusedVisits, 0);
  const other = session.variation(branch, [4, 9]);
  const alternative = request(session, 12, [], other);
  assert.equal(alternative.line.length, 2);
  assert.deepEqual(await agent.search(alternative), await mcts().search(alternative));
});

test("an automated retry can always leave a position where every placement fails", async () => {
  const session = new MatchSession({ game: "quantum-go", board: compileClegBoard("rectB(1,1);"),
    failedPlacement: "retry" }, "Retry");
  const agent = mcts();
  const failed = [0, 1];
  for (let i = 0; i < 3; i++) {
    assert.equal((await review(agent, request(session, 4))).recovery, undefined);
    session.submit(session.revision, failed);
  }
  const task = request(session, 16);
  const report = await review(agent, task);
  assert.ok(report.actions.some(p => p.action === 0));
  const pending = await agent.search(request(session, 4, [0]));
  assert.ok("choice" in pending && pending.choice.selections.length === 1);
  const recovery = await play(agent, task);
  assert.deepEqual(recovery.choice.move, { fields: {} });
  session.submit(session.revision, recovery.choice.move);
  assert.equal((await review(agent, request(session, 4))).recovery, undefined);
});

test("analysis respects superko even when a different history reaches the same board", async () => {
  const setup = Array<number>(25).fill(0);
  for (const point of [12, 8, 18, 14]) setup[point] = 1;
  for (const point of [7, 17, 11]) setup[point] = 2;
  const rules = { ...standardGo(5), koRule: "positional", setup } as const;
  const played = new MatchSession({ game: "go", rules: {
    ...rules, turns: [{ player: 1, stones: [2] }, { player: 0, stones: [1] }],
  } }, "Captured");
  played.submit(0, [13, played.game.actions(0).finish]);
  const after = [...setup];
  after[12] = 0;
  after[13] = 2;
  const fresh = new MatchSession({ game: "go", rules: { ...rules, setup: after } }, "Set up");
  assert.deepEqual(played.game.view(played.head).pieces, fresh.game.view(0).pieces);
  const agent = mcts();
  for (const session of [played, fresh, played]) {
    const report = await review(agent, request(session, 12));
    assert.equal(report.actions.some(p => p.action === 12), session === fresh);
  }
});

test("a timed play can stop early while review still gets the requested visits", async () => {
  const session = new MatchSession({ game: "checkers" }, "Clock", undefined, { initialMs: 3000, incrementMs: 0 });
  session.startClock(0);
  const review = request(session, 12);
  const move = requestSearch("test", session, 0, review.settings, [], "play", 2999);
  assert.equal(review.stopAt, undefined);
  assert.ok(move.stopAt! <= Date.now());
  const report = await play(mcts(), move);
  assert.equal(report.evaluation?.visits, 1);
  assert.ok(session.game.actions(0, report.choice.selections).finishKind);
  assert.equal((await mcts().search(review)).evaluation?.visits, 12);
});

test("stopping a search drops its late reply even after another job has started", async () => {
  const session = new MatchSession({ game: "othello" }, "Othello");
  const task = request(session, 1);
  const callbacks: ((reply: Response) => void)[] = [];
  const client = new AgentClient(receive => {
    callbacks.push(receive);
    return { send() {}, stop() {} };
  });
  const old = client.search(task);
  client.stop();
  const latest = client.search(task);
  callbacks[0]({ root: task.root, error: "obsolete" });
  const reply = await nativeAgent().respond(task);
  callbacks[1](reply);
  assert.equal(await old, undefined);
  const report = await latest;
  assert.ok(report?.evaluation?.visits);
  const invalid = client.search(task);
  callbacks[1]({ ...reply, root: { ...task.root, actor: 1 } });
  await assert.rejects(invalid, /different position/);
});
