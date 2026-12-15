import assert from "node:assert/strict";
import test from "node:test";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { remoteSearch, type ServerInfo } from "../src/ai/remote.js";
import { requestSearch, type Analysis, type EngineReport } from "../src/ai/protocol.js";
import { standardGo } from "../src/games/go/config.js";
import { MatchSession } from "../src/match/session.js";
import { serverFixture } from "./server-fixture.js";
import { workDirectory } from "./work-directory.js";
import { testCheckpoint } from "./ai-fixture.js";
import { loadModels } from "../src/ai/node-models.js";
import { ServerAgents } from "../src/server/agents.js";
import { openDatabase } from "../src/server/database.js";
import { Matches } from "../src/server/matches.js";

test("server analysis replays a private line without accepting checkpoints or committing moves", async t => {
  const files = ["a", "b"].map(id => ({ id, encoder: "othello-v1", weights: testCheckpoint() }));
  const { request } = await serverFixture(t, new Map([["othello", files]]));
  const session = new MatchSession({ game: "othello" }, "Local only");
  const { data: info } = await request<ServerInfo>("/ai");
  assert.deepEqual(info.checkpoints.othello, files.map(({ id, encoder }) => ({ id, encoder })));
  const settings = { evaluator: "neural", checkpointId: "b", temperature: 0, visits: 8 };
  const body = () => remoteSearch({ ...requestSearch("private", session, session.head, settings), checkpoint: testCheckpoint() });
  assert.ok(!("checkpoint" in body()) && !("root" in body()));
  const { data } = await request<{ report: Analysis }>("/ai", body());
  assert.equal(data.report.visits, 8);
  assert.equal(session.head, 0);
  session.submit(0, data.report.candidates[0].move);
  const next = body();
  const { data: reply } = await request<{ report: Analysis }>("/ai", next);
  session.submit(1, reply.report.candidates[0].move);
  assert.ok(!JSON.stringify(reply).includes("valueBias"));
  for (const bad of [{ checkpoint: testCheckpoint() }, { actor: 0 }, { settings: { ...settings, visits: 513 } },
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
    evaluator: "random-no-eye-fill", temperature: 0, visits: 50,
  }));
  const { data } = await request<{ report: EngineReport }>("/ai", body);
  assert.ok("sample" in data.report);
  assert.ok([5, 8].includes(data.report.sample.selections[0]));
  await request("/ai", { ...body, prefix: [0] }, {}, 400);
});

test("online AI seats are server controlled and resume after a restart", { timeout: 15_000 }, async t => {
  const db = openDatabase(":memory:");
  t.after(() => db.close());
  const host = { key: "alpha", name: "Alpha" };
  const engine = { evaluator: "neural", checkpointId: "trial", visits: 16, temperature: 0.6 };
  const setup = { config: { game: "othello" }, title: "Analysis", listed: true, seats: [{ engine }, "open"] };
  const dir = await workDirectory("models");
  t.after(dir.remove);
  await mkdir(join(dir.path, "othello"));
  await writeFile(join(dir.path, "othello", "trial.json"), JSON.stringify(testCheckpoint()));
  await writeFile(join(dir.path, "othello", "another.json"), JSON.stringify({ ...testCheckpoint(), valueBias: 0.4 }));
  const original = new Matches(db, undefined, undefined, loadModels(dir.path));
  assert.throws(() => original.create(host, { ...setup, seats: [{ engine: { ...engine, visits: 513 } }, "host"] }), /budget/);
  assert.throws(() => original.create(host, { ...setup, seats: [{ engine: { ...engine, evaluator: "material" } }, "host"] }), /unavailable/);
  const room = original.create(host, setup);
  assert.equal(room.mode, "waiting");
  assert.throws(() => original.join(room.id, host, 0), /unavailable/);
  original.join(room.id, host, 1);
  assert.throws(() => original.mutate(room.id, host, {
    revision: 1, requestId: "not-ai", action: { kind: "play", decision: [19, 64] },
  }), /another player's turn/);
  const offline = new Matches(db);
  assert.throws(() => offline.create(host, setup), /unavailable/);
  assert.equal(offline.view(room.id, host).seats[0].engine?.evaluator, "position-mobility");
  assert.equal(offline.engineRequest(room.id)!.settings.evaluator, "position-mobility");
  const matches = new Matches(db, undefined, undefined, loadModels(dir.path));
  const request = matches.engineRequest(room.id)!;
  assert.deepEqual(request.settings, engine);
  assert.deepEqual(request.checkpoint, testCheckpoint());
  assert.ok(!JSON.stringify(matches.view(room.id)).includes("othello-v1"));
  const moved = new Promise<void>(resolve => {
    matches.onCommit(current => { if (current.session.head > 0) resolve(); });
  });
  const agents = new ServerAgents(matches);
  try {
    await moved;
    const view = matches.view(room.id, host);
    assert.deepEqual(view.viewerSeats, [1]);
    assert.equal(view.seats[0].user, null);
    assert.deepEqual(view.seats[0].engine, engine);
    assert.equal(view.game.head, 1);
    assert.throws(() => matches.playEngine(request.root, { fields: {} }), /turn has changed/);
    assert.equal(matches.view(room.id).game.head, 1);
  } finally {
    agents.close();
  }
});
