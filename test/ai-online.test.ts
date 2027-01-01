import assert from "node:assert/strict";
import test from "node:test";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { remoteSearch, type ServerInfo } from "../src/ai/remote.js";
import { requestSearch } from "../src/match/engine.js";
import type { Analysis, ChosenMove, EngineReport, Review } from "../src/ai/protocol.js";
import { standardGo } from "../src/games/go/config.js";
import { readSetup } from "../src/match/game-requests.js";
import { MatchSession } from "../src/match/session.js";
import { serverFixture } from "./server-fixture.js";
import { workDirectory } from "./work-directory.js";
import { testCheckpoint } from "./ai-fixture.js";
import { publicInfo } from "../src/ai/evaluators.js";
import { loadModels } from "../src/ai/node-models.js";
import { ServerAgents } from "../src/server/agents.js";
import { openDatabase } from "../src/server/database.js";
import { Matches } from "../src/server/matches.js";

test("both ONNX loaders can fetch the runtime they request", async t => {
  const { root } = await serverFixture(t);
  for (const entry of ["ort.wasm.min.mjs", "ort.webgpu.min.mjs"]) {
    // A worker can silently fall back to WASM when a GPU asset is missing.
    // Follow the installed loader's own references so upgrades stay covered.
    let url = new URL("/build/" + entry, root());
    for (const extension of ["mjs", "wasm"]) {
      const response = await fetch(url);
      assert.equal(response.status, 200, url.href);
      const dependency = (await response.text()).match(new RegExp("ort-wasm-[\\w.-]+\\." + extension))?.[0];
      assert.ok(dependency, url.href);
      url = new URL(dependency, url);
    }
    const binary = await fetch(url, { method: "HEAD", headers: { "Accept-Encoding": "identity" } });
    assert.equal(binary.status, 200, url.href);
    assert.equal(binary.headers.get("content-type"), "application/wasm");
  }
});

test("server discovery groups root and nested models by metadata and deduplicates copies", async t => {
  const dir = await workDirectory("models");
  t.after(dir.remove);
  const nested = join(dir.path, "go", "Trial 2");
  await mkdir(nested, { recursive: true });
  const first = testCheckpoint(0.3, "candidate"), second = testCheckpoint(-0.3, "candidate");
  await writeFile(join(dir.path, "candidate.onnx"), first.bytes);
  await writeFile(join(nested, "candidate.ONNX"), second.bytes);
  await writeFile(join(nested, "copy.onnx"), first.bytes);
  const { request } = await serverFixture(t, loadModels(dir.path));
  const { data } = await request<ServerInfo>("/ai");
  assert.deepEqual(data.checkpoints, { othello: [publicInfo(first), publicInfo(second)] });
});

test("server analysis replays a private line without accepting checkpoints or committing moves", async t => {
  const files = [testCheckpoint(0.3, "a"), testCheckpoint(-0.3, "b")];
  const { request } = await serverFixture(t, new Map([["othello", files]]));
  const session = new MatchSession({ game: "othello" }, "Local only");
  const { data: info } = await request<ServerInfo>("/ai");
  assert.deepEqual(info.checkpoints.othello, files.map(publicInfo));
  const settings = { algorithm: "mcts", evaluator: "neural", checkpointId: files[1].id, temperature: 0, visits: 8 } as const;
  const body = () => remoteSearch({ ...requestSearch("private", session, session.head, settings), checkpoint: files[1] });
  assert.ok(!("checkpoint" in body()) && !("root" in body()));
  const { data } = await request<{ report: Review<Analysis> }>("/ai", body());
  assert.equal(data.report.evaluation.visits, 8);
  assert.equal(session.head, 0);
  session.submit(0, [data.report.evaluation.actions[0].action, session.game.actions(0).finish]);
  const next = body();
  assert.equal(next.settings.algorithm, "mcts");
  const { data: reply } = await request<{ report: ChosenMove<Analysis>; serverVersion: string }>("/ai", { ...next, operation: "play" });
  session.submit(1, reply.report.choice.move);
  assert.equal(reply.serverVersion, info.version);
  assert.deepEqual(Object.keys(reply).sort(), ["report", "serverVersion"]);
  for (const bad of [{ checkpoint: testCheckpoint() }, { actor: 0 }, { settings: { ...settings, visits: 513 } },
    { settings: { ...settings, search: { puct: { logGrowthBase: 0 } } } },
    { settings: { ...settings, search: { puct: { mode: "unknown" } } } },
    { settings: { ...settings, search: { puct: { logGrowthCoeff: -1 } } } },
    { settings: { ...settings, search: { utility: { dynamicScoreFraction: 0.5 } } } },
    { settings: { ...settings, search: { visits: 16 } } },
    { settings: { ...settings, algorithm: "unknown" } },
    { settings: { ...settings, algorithm: "constructor" } },
    { settings: { ...settings, algorithm: "random" } },
    { settings: { algorithm: "random-no-eye-fill" } },
    { settings: { ...settings, evaluator: "mobility" } }, { settings: { ...settings, checkpointId: "missing" } },
    { settings: { ...settings, temperature: -1 } }, { line: [{ kind: "chance", outcome: "bad" }] }]) {
    await request("/ai", { ...next, ...bad }, {}, 400);
  }
  const { data: directory } = await request<{ matches: unknown[] }>("/matches");
  assert.deepEqual(directory.matches, []);
});

test("the server samples a Go placement and rejects drafts that fill an eye", async t => {
  const { request } = await serverFixture(t);
  // The corner at 0 is an eye. The two adjacent empty sites at 5 and 8 are not.
  const rules = { ...standardGo(3), setup: [0, 1, 1, 1, 1, 0, 1, 1, 0] };
  const session = new MatchSession({ game: "go", rules }, "One eye");
  const body = remoteSearch(requestSearch("go", session, 0, {
    algorithm: "random-no-eye-fill",
  }));
  const { data } = await request<{ report: EngineReport }>("/ai", body);
  assert.ok("choice" in data.report);
  assert.ok([5, 8].includes(data.report.choice.selections[0]));
  await request("/ai", { ...body, prefix: [0] }, {}, 400);
});

test("online AI seats are server controlled and resume after a restart", { timeout: 15_000 }, async t => {
  const db = openDatabase(":memory:");
  t.after(() => db.close());
  const host = { key: "alpha", name: "Alpha" };
  const trial = testCheckpoint(0.3, "trial");
  const engine = { algorithm: "mcts", evaluator: "neural", checkpointId: trial.id, visits: 16, temperature: 0.6 } as const;
  const setup = { config: { game: "othello" }, title: "Analysis", listed: true, seats: [{ engine }, "open"] } as const;
  const dir = await workDirectory("models");
  t.after(dir.remove);
  await mkdir(join(dir.path, "othello"));
  await writeFile(join(dir.path, "othello", "trial.onnx"), trial.bytes);
  await writeFile(join(dir.path, "othello", "another.onnx"), testCheckpoint(0.4).bytes);
  const original = new Matches(db, undefined, undefined, loadModels(dir.path));
  const invalid = { ...setup, seats: [{ engine: { ...engine, algorithm: "unknown" } }, "host"] };
  assert.throws(() => original.create(host, readSetup(invalid)), /algorithm/);
  assert.throws(() => original.create(host, { ...setup, seats: [{ engine: { ...engine, visits: 513 } }, "host"] }), /budget/);
  assert.throws(() => original.create(host, { ...setup, seats: [{ engine: { ...engine, evaluator: "material" } }, "host"] }), /unavailable/);
  assert.throws(() => original.create(host, { ...setup, seats: [{ engine: { algorithm: "random-no-eye-fill" } }, "host"] }), /unavailable/);
  const room = original.create(host, setup);
  assert.equal(room.mode, "waiting");
  assert.throws(() => original.join(room.id, host, 0), /unavailable/);
  original.join(room.id, host, 1);
  assert.throws(() => original.mutate(room.id, host, {
    revision: 1, requestId: "not-ai", action: { kind: "play", decision: [19, 64] },
  }), /another player's turn/);
  // A different file with the same alias must never take over this seat.
  await writeFile(join(dir.path, "othello", "trial.onnx"), testCheckpoint(-0.5).bytes);
  const other = original.create(host, { ...setup, seats: [{ engine }, "host"] });
  const offline = new Matches(db, undefined, undefined, loadModels(dir.path));
  assert.throws(() => offline.create(host, setup), /unavailable/);
  const replacement = { algorithm: "mcts", evaluator: "position-mobility", visits: 16, temperature: 0.6 };
  assert.deepEqual(offline.engineRequest(room.id)!.settings, replacement);
  assert.deepEqual(offline.view(room.id, host).seats[0].engine, { ...replacement, fallbackFor: engine });
  const fallback = offline.engineRequest(other.id)!;
  offline.playEngine(fallback, { fields: { at: { kind: "vertex", id: 19 } } });
  await writeFile(join(dir.path, "othello", "trial.onnx"), trial.bytes);
  const random = { algorithm: "random" } as const;
  const sampled = original.create(host, { ...setup, seats: [{ engine: random }, "host"] });
  const matches = new Matches(db, undefined, undefined, loadModels(dir.path));
  assert.deepEqual(matches.engineRequest(sampled.id)!.settings, random);
  assert.deepEqual(matches.view(other.id, host).seats[0].engine, { ...engine, fallbackTurns: 1 });
  const request = matches.engineRequest(room.id)!;
  assert.deepEqual(request.settings, engine);
  assert.throws(() => matches.playEngine({ ...request, settings: { ...engine, visits: 9 } }, { fields: {} }), /turn has changed/);
  assert.throws(() => offline.playEngine(request, { fields: {} }), /turn has changed/);
  assert.equal(request.checkpoint?.id, trial.id);
  assert.ok(!JSON.stringify(matches.view(room.id)).includes("othello-v2"));
  const moved = Promise.all([room.id, sampled.id].map(id => new Promise<void>(resolve => {
    matches.onCommit(current => { if (current.id === id && current.session.head > 0) resolve(); });
  })));
  const agents = new ServerAgents(matches);
  try {
    await moved;
    assert.deepEqual(matches.view(sampled.id, host).seats[0].engine, random);
    assert.equal(matches.view(sampled.id, host).game.head, 1);
    const view = matches.view(room.id, host);
    assert.deepEqual(view.viewerSeats, [1]);
    assert.equal(view.seats[0].user, null);
    assert.deepEqual(view.seats[0].engine, engine);
    assert.equal(view.game.head, 1);
    assert.throws(() => matches.playEngine(request, { fields: {} }), /turn has changed/);
    assert.equal(matches.view(room.id).game.head, 1);
  } finally {
    agents.close();
  }
});
