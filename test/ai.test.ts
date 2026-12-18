import assert from "node:assert/strict";
import test from "node:test";
import { testCheckpoint } from "./ai-fixture.js";
import { availableEvaluators, incompatibility, publicInfo } from "../src/ai/evaluators.js";
import { NativeMcts } from "../src/ai/mcts.js";
import { NativeLine, nativeAgent } from "../src/ai/native.js";
import { engineMove } from "../src/ai/decision.js";
import { AgentClient } from "../src/ai/client.js";
import { currentRoot, requestSearch } from "../src/match/engine.js";
import type { Response } from "../src/ai/protocol.js";
import { parseCommand } from "../src/core/commands.js";
import { compileClegBoard } from "../src/core/cleg/index.js";
import { standardGo } from "../src/games/go/config.js";
import { MatchSession } from "../src/match/session.js";


function request(session: MatchSession, visits: number, draft: number[] = [], node = session.head) {
  const settings = { algorithm: "mcts", evaluator: session.game.info.evaluators[0].id, temperature: 0, visits } as const;
  return { ...requestSearch("test", session, node, settings, draft), seed: 12345 };
}

test("model discovery checks the resolved embedding separately from the Go program", () => {
  const source = "trihexB(5);";
  const rules = { ...standardGo(9, compileClegBoard(source)), cleg: { source, seed: 0 } };
  const { info } = new MatchSession({ game: "go", rules }, "Triangle lattice").game;
  const { key, encoder } = info.evaluators.find(e => e.id === "neural")!;
  const graph = { name: "Graph", id: "graph", game: "go", encoder: encoder!, keys: [key!] };
  const grid = { sideLens: [21, 18], embedScale: 2, connPx: 0 };
  const cnn = publicInfo({ ...graph, id: "cnn", grid });
  const collision = publicInfo({ ...graph, id: "overlap", grid: { ...grid, embedScale: 1 } });
  const small = publicInfo({ ...graph, id: "small", grid: { ...grid, sideLens: [20, 18] } });
  const options = availableEvaluators(info, [graph, cnn, collision, small]);
  assert.deepEqual(options.find(e => e.id === "neural")!.checkpoints.map(c => c.id), ["graph", "cnn"]);
  assert.match(incompatibility(info, collision)!, /share CNN cell/);
  assert.match(incompatibility(info, small)!, /axis 0/);
});

test("search stays outside the recorded tree and returns complete legal moves in all games", async () => {
  const agent = new NativeMcts(new NativeLine());
  const random = nativeAgent();
  for (const config of [
    { game: "othello", dimensions: { width: 6, height: 8 } }, { game: "go", rules: standardGo(5) },
    { game: "hex", size: 5 }, { game: "gomoku", size: 7 }, { game: "chess" }, { game: "dots" },
    { game: "amazons" }, { game: "checkers" }, { game: "quantum-go", board: compileClegBoard("rectB(4, 3);") },
  ]) {
    const session = new MatchSession(config, config.game);
    const { game } = session;
    const root = request(session, 12);
    const report = await agent.search({ ...root, includeOwnership: true });
    if (config.game === "go") {
      assert.equal(report.ownership?.samples, 12);
      assert.equal(report.ownership.points.length, game.info.board.vertices.length);
    } else if (config.game !== "quantum-go") assert.equal(report.ownership, undefined);
    assert.equal(game.size, 1, config.game);
    assert.deepEqual(game.info.samplers, config.game === "go" ? ["random", "random-no-eye-fill"] : ["random"]);
    assert.ok(game.info.evaluators.every(e => !game.info.samplers.includes(e.id)));
    const sampled = await random.search({ ...root, settings: { algorithm: "random" } });
    assert.ok("choice" in sampled && game.actions(0, sampled.choice.selections).canFinish, config.game);
    const site = report.candidates.find(c => c.selections.length > 1)?.selections[0];
    if (site !== undefined) {
      const task = requestSearch("test", session, 0, { algorithm: "random" }, [site]);
      const partial = await random.search(task);
      assert.ok("choice" in partial && partial.choice.selections.includes(site));
      assert.ok(game.actions(0, partial.choice.selections).canFinish);
    }
    const replay = new MatchSession(config, config.game);
    assert.deepEqual(report.line[0].move, report.candidates[0].move);
    for (const step of report.line) {
      assert.equal(replay.game.actor(replay.head), step.actor);
      assert.ok(replay.game.actions(replay.head, step.selections).canFinish);
      replay.submit(replay.revision, step.move);
    }
    assert.equal(report.visits, 12);
    assert.equal(report.candidates.reduce((n, c) => n + c.visits, 0), report.visits, config.game);
    assert.deepEqual(report.values.length, game.info.seats.length);
    assert.ok(report.values.every(v => v >= -1 && v <= 1));
    assert.ok(Math.abs(report.policy.reduce((p, a) => p + a.prior, 0) - 1) < 1e-5);
    for (const candidate of report.candidates) {
      assert.ok(game.actions(0, candidate.selections).canFinish, config.game);
      assert.ok(session.variation(0, candidate.move) > 0, config.game);
    }
    session.submit(0, report.candidates[0].move);
    assert.equal(currentRoot(root.root, "test", session), false);
    assert.equal((await agent.search(request(session, 4))).values.length, game.info.seats.length);
  }
});

test("Random draws complete chess moves and honors a selected source", async () => {
  const game = new MatchSession({ game: "chess" }, "Chess");
  const agent = nativeAgent();
  const draw = async (prefix: number[], seed: number) => {
    const task = requestSearch("test", game, 0, { algorithm: "random" }, prefix);
    const report = await agent.search({ ...task, seed });
    assert.ok("choice" in report);
    assert.deepEqual(engineMove(report, task.settings), report.choice.move);
    return report.choice.selections;
  };
  const moves = [];
  for (let seed = 0; seed < 160; seed++) moves.push(await draw([], seed));
  assert.equal(new Set(moves.map(m => m.join(","))).size, 20);
  const [source] = moves[0];
  assert.equal((await draw([source], 1))[0], source);
});

test("neural evaluation is repeatable, reuses the played subtree, and rebuilds after rewind", async () => {
  const session = new MatchSession({ game: "othello" }, "Othello");
  const agent = new NativeMcts(new NativeLine());
  const task = request(session, 64);
  assert.equal(task.settings.evaluator, "position-mobility");
  const search = (evaluator: string) => agent.search({ ...task, settings: { ...task.settings, evaluator } });
  const mobility = await search("mobility");
  const corners = await search("corners");
  assert.equal(corners.reusedVisits, 0);
  assert.notDeepEqual(corners.values, mobility.values);
  assert.equal((await search("corners")).reusedVisits, corners.visits);
  const checkpoint = testCheckpoint();
  assert.throws(() => testCheckpoint(0.3, "bad-shape", 17), /ONNX shape/);
  const neural = (visits: number) => ({
    ...request(session, visits), settings: { ...task.settings, evaluator: "neural", checkpointId: checkpoint.id, visits }, checkpoint,
  });
  await assert.rejects(agent.search({ ...neural(8), checkpoint: undefined }), /model is unavailable/);
  await assert.rejects(agent.search({ ...neural(8), checkpoint: testCheckpoint(-0.3) }), /model changed/);
  const first = await agent.search(neural(64));
  assert.deepEqual(first, await new NativeMcts(new NativeLine()).search(neural(64)));
  const best = first.candidates[0];
  session.submit(0, best.move);
  const next = neural(16);
  const reply = await agent.search(next);
  assert.equal(reply.reusedVisits, best.visits);
  assert.equal(reply.visits, best.visits + 16);
  assert.equal(currentRoot(next.root, "test", session), true);
  session.rewind(1, 0);
  assert.equal(currentRoot(next.root, "test", session), false);
  assert.equal(currentRoot(task.root, "test", session), false);
  assert.deepEqual(await agent.search(neural(64)), first);
  assert.equal((await agent.search(request(session, 4))).reusedVisits, 0);
});

test("move temperature samples by visits and leaves the analysis intact", async () => {
  const session = new MatchSession({ game: "othello" }, "Sampling");
  const task = request(session, 24);
  const report = await new NativeMcts(new NativeLine()).search(task);
  const [first, second] = report.candidates;
  const choices = { ...report, candidates: [{ ...first, visits: 3 }, { ...second, visits: 1 }] };
  const pick = (temperature: number) => engineMove(choices, { ...task.settings, temperature }, size => Math.floor(0.8 * size));
  assert.deepEqual(pick(0), first.move);
  assert.deepEqual(pick(0.5), first.move);
  assert.deepEqual(pick(1), second.move);
  assert.deepEqual(engineMove({ ...choices, recovery: first }, { ...task.settings, temperature: 1 }, size => size - 1), first.move);
  assert.deepEqual(parseCommand("em 4"), { kind: "ai", count: 4 });
  assert.deepEqual(parseCommand("ai 24 3"), { kind: "ai", visits: 24, count: 3 });
  for (const text of ["ai 10 0", "em 2.5", "temp -1", "temp Infinity"]) assert.throws(() => parseCommand(text));
});

test("a verified back-rank mate ranks ahead of popular nonwinning moves", async () => {
  const session = new MatchSession({ game: "chess", fen: "6k1/5ppp/8/8/8/3Q4/6PP/6K1 w - - 0 1" }, "Mate");
  // Use uniform priors so tuning Positional doesn't change which moves the test explores.
  const task = request(session, 96);
  const [best, ...others] = (await new NativeMcts(new NativeLine()).search({
    ...task, settings: { ...task.settings, evaluator: "material" },
  })).candidates;
  assert.equal(best.winsNow, true);
  assert.ok(others.some(move => !move.winsNow && move.visits > best.visits));
  session.submit(0, best.move);
  assert.equal(session.game.view(session.head).result?.kind, "checkmate");
});

test("a Quantum Go draft can finish or continue, and sampled collapses replay on the selected branch", async () => {
  const session = new MatchSession({ game: "quantum-go", board: compileClegBoard("rectB(3, 3);"),
    resolution: "random", touchAutocollapse: false }, "Groups");
  const agent = new NativeMcts(new NativeLine());
  const task = request(session, 128, [8, 0]);
  const opening = await agent.search(task);
  assert.ok(opening.policy.some(p => p.action === 9 && p.visits));
  assert.ok(opening.candidates.some(c => c.selections.length === 3));
  for (const c of opening.candidates) assert.deepEqual(c.selections.slice(0, 2), [8, 0]);
  assert.equal(currentRoot(task.root, "test", session, 0, [0, 8]), false);
  session.submit(0, [0, 8, 9]);
  const branch = session.head;
  const contact = request(session, 64, [1, 3, 6]);
  const one = await agent.search(contact);
  assert.equal(one.candidates.length, 1);
  assert.equal(one.line.length, 1, "the next state requires chance resolution");
  session.submit(1, [1, 3, 6, 9]);
  const settled = request(session, 16);
  assert.ok(settled.line.some(e => e.kind === "chance"));
  assert.ok((await agent.search(settled)).reusedVisits > 0);
  const other = session.variation(branch, [4, 9]);
  const alternative = request(session, 12, [], other);
  assert.equal(alternative.line.length, 2);
  assert.deepEqual(await agent.search(alternative), await new NativeMcts(new NativeLine()).search(alternative));
});

test("an automated retry can always leave a position where every placement fails", async () => {
  const session = new MatchSession({ game: "quantum-go", board: compileClegBoard("rectB(1,1);"),
    failedPlacement: "retry" }, "Retry");
  const agent = new NativeMcts(new NativeLine());
  const failed = [0, 1];
  for (let i = 0; i < 3; i++) {
    assert.equal((await agent.search(request(session, 4))).recovery, undefined);
    session.submit(session.revision, failed);
  }
  const task = request(session, 16);
  const report = await agent.search(task);
  assert.ok(report.policy.some(p => p.action === 0));
  assert.equal((await agent.search(request(session, 4, [0]))).recovery, undefined);
  assert.deepEqual(engineMove(report, task.settings), { fields: {} });
  session.submit(session.revision, engineMove(report, task.settings));
  assert.equal((await agent.search(request(session, 4))).recovery, undefined);
});

test("analysis respects superko even when a different history reaches the same board", async () => {
  const setup = Array<number>(25).fill(0);
  for (const point of [12, 8, 18, 14]) setup[point] = 1;
  for (const point of [7, 17, 11]) setup[point] = 2;
  const rules = { ...standardGo(5), koRule: "positional", setup };
  const played = new MatchSession({ game: "go", rules: {
    ...rules, turns: [{ player: 1, stones: [2] }, { player: 0, stones: [1] }],
  } }, "Captured");
  played.submit(0, [13, played.game.actions(0).finish]);
  const after = [...setup];
  after[12] = 0;
  after[13] = 2;
  const fresh = new MatchSession({ game: "go", rules: { ...rules, setup: after } }, "Set up");
  assert.deepEqual(played.game.view(played.head).pieces, fresh.game.view(0).pieces);
  const agent = new NativeMcts(new NativeLine());
  for (const session of [played, fresh, played]) {
    const report = await agent.search(request(session, 12));
    assert.equal(report.policy.some(p => p.action === 12), session === fresh);
  }
});

test("a timed play can stop early while review still gets the requested visits", async () => {
  const session = new MatchSession({ game: "checkers" }, "Clock", undefined, { initialMs: 3000, incrementMs: 0 });
  session.startClock(0);
  const review = request(session, 12);
  const move = requestSearch("test", session, 0, review.settings, [], "play", 2999);
  assert.equal(review.stopAt, undefined);
  assert.ok(move.stopAt! <= Date.now());
  const report = await new NativeMcts(new NativeLine()).search(move);
  assert.equal(report.visits, 1);
  assert.ok(session.game.actions(0, report.candidates[0].selections).canFinish);
  assert.equal((await new NativeMcts(new NativeLine()).search(review)).visits, 12);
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
  assert.ok(report && "visits" in report && report.visits);
  const invalid = client.search(task);
  callbacks[1]({ ...reply, root: { ...task.root, actor: 1 } });
  await assert.rejects(invalid, /different position/);
});
