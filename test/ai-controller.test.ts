import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { SearchAgent } from "../src/ai/agent.js";
import { AnalysisCache } from "../src/ai/cache.js";
import { AgentClient } from "../src/ai/client.js";
import type { EngineReport } from "../src/ai/protocol.js";
import { requestSearch, searchRoot } from "../src/match/engine.js";
import { MatchSession } from "../src/match/session.js";
import { AiController } from "../src/web/ai-controller.js";
import { LocalMatch } from "../src/web/match-access.js";
import { testCheckpoint } from "./ai-fixture.js";

const settings = { host: "browser", evaluator: "position-mobility", visits: 16, temperature: 0 } as const;

test("match events schedule one turn, pause invalidates its reply, and unfinished branches can play", async () => {
  const session = new MatchSession({ game: "othello" }, "Controller");
  const match = new LocalMatch("test", session, { players: [settings, null] });
  const report = await new SearchAgent().search(requestSearch(match.id, session, 0, settings));
  assert.ok("candidates" in report);
  const jobs: ((report: EngineReport) => void)[] = [];
  let moves = 0;
  let node = 0;
  const view = () => ({ match, node, blocked: false, draft: [] });
  const controller = new AiController({
    stop() {},
    lookup: () => undefined,
    start(position) {
      const root = searchRoot(match.id, session, position.node, []);
      return { root, result: new Promise<EngineReport>(resolve => jobs.push(resolve)), cached: false };
    },
  }, {
    changed() {}, feedback: assert.fail, defer: queueMicrotask,
    async submit(move) {
      moves++;
      session.submit(session.revision, move);
      node = session.head;
      controller.positionChanged(view());
    },
  });
  controller.positionChanged(view(), true);
  controller.positionChanged(view());
  assert.equal(controller.snapshot().running, true);
  assert.equal(controller.snapshot().automatic, true);
  assert.equal(jobs.length, 1);
  controller.togglePause();
  jobs[0](report);
  await setImmediate();
  assert.equal(moves, 0);
  controller.togglePause();
  jobs[1](report);
  await setImmediate();
  assert.equal(moves, 1);
  match.localAI.players = [settings, settings];
  node = 0;
  controller.positionChanged(view(), true);
  assert.equal(jobs.length, 2);
  node = await match.vary(0, report.candidates[1].move);
  controller.positionChanged(view(), true);
  assert.equal(jobs.length, 3);
  controller.stop();
  assert.equal(controller.snapshot().running, false);
  assert.equal(jobs.length, 3);
});

test("the worker confirms resident models and temperature changes reuse completed reports", async () => {
  const session = new MatchSession({ game: "othello" }, "Resident models");
  const task = requestSearch("test", session, 0, settings);
  const cache = new AnalysisCache();
  let copies = 0;
  const client = new AgentClient(receive => {
    const agent = new SearchAgent();
    return {
      send(request) {
        if (request.checkpoint) copies++;
        void agent.respond(structuredClone(request)).then(receive);
      },
      stop() {},
    };
  });
  const [a, b] = [testCheckpoint(), testCheckpoint(-0.3)];
  for (const checkpoint of [a, undefined, b, a, b]) {
    const choice = checkpoint ? { ...settings, evaluator: "neural", checkpointId: checkpoint.id } : settings;
    const report = await client.search({ ...task, settings: choice, checkpoint });
    assert.ok(report && "candidates" in report);
    const key = { game: session.game, node: 0, prefix: [], settings: choice, host: settings.host };
    cache.put(key, report);
    assert.equal(cache.get({ ...key, settings: { ...choice, temperature: 1 } }), report);
  }
  assert.equal(copies, 2);
  client.stop();
  await client.search({ ...task, settings: { ...settings, evaluator: "neural", checkpointId: a.id }, checkpoint: a });
  assert.equal(copies, 3);
  client.stop();
});
