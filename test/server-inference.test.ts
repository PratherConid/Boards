import assert from "node:assert/strict";
import test from "node:test";
import { requestSearch } from "../src/match/engine.js";
import { MatchSession } from "../src/match/session.js";
import { spawnAgent } from "../src/server/engine-worker.js";
import { EngineRegistry } from "../src/server/external-engines/registry.js";
import { ServerInference } from "../src/server/inference.js";
import { testCheckpoint } from "./ai-fixture.js";

test("server play and review share a loading predictor across search cancellation", { timeout: 10_000 }, async () => {
  const file = testCheckpoint();
  const game = new MatchSession({ game: "othello" }, "Review");
  const settings = { algorithm: "mcts", evaluator: "neural", checkpointId: file.id, visits: 4, temperature: 0 } as const;
  const task = { ...requestSearch("test", game, 0, settings), checkpoint: file, seed: 1 };
  const engines = new EngineRegistry();
  let started!: () => void, finish!: () => void;
  const loading = new Promise<void>(resolve => { started = resolve; });
  const ready = new Promise<void>(resolve => { finish = resolve; });
  let loads = 0, closes = 0;
  const inference = new ServerInference({ device: "cuda:1" }, async (_, device, bytes) => {
    loads++;
    started();
    await ready;
    assert.equal(device, "cuda:1");
    assert.equal(bytes, file.bytes);
    return {
      async predict(input) {
        return JSON.stringify({ sites: JSON.parse(input).degree, extras: [0], pairwiseAhead: [0.65, 0, 0.35] });
      },
      async close() { closes++; },
    };
  });
  const review = spawnAgent(engines, inference), play = spawnAgent(engines, inference);
  try {
    const cancelled = review.search(task);
    await Promise.race([loading, cancelled]);
    review.stop();
    assert.equal(await cancelled, undefined);
    const replacement = review.search({ ...task, operation: "review" });
    const turn = play.search({ ...task, operation: "play" });
    finish();
    const [analysis, move] = await Promise.all([replacement, turn]);
    assert.ok(analysis && "visits" in analysis && analysis.visits === settings.visits);
    assert.deepEqual(move, analysis);
    assert.equal(loads, 1);
  } finally {
    finish();
    review.stop();
    play.stop();
    await inference.close();
    await engines.close();
  }
  assert.equal(closes, 1);
});

test("server releases idle weights before loading a replacement and never evicts an active model", async () => {
  const [a, b, c] = [0.1, 0.2, 0.3].map(bias => testCheckpoint(bias));
  const resident = new Set<Uint8Array>();
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  const inference = new ServerInference({ device: "cpu" }, async (_, _device, bytes) => {
    assert.ok(resident.size < 2);
    resident.add(bytes);
    return {
      async predict(input) { if (bytes === a.bytes) await held; return input; },
      async close() { resident.delete(bytes); },
    };
  });
  const signal = new AbortController().signal;
  try {
    const first = inference.predict(a, "first", signal);
    await inference.predict(b, "second", signal);
    await inference.predict(c, "third", signal);
    assert.deepEqual([...resident], [a.bytes, c.bytes]);
    release();
    assert.equal(await first, "first");
  } finally {
    release();
    await inference.close();
  }
  assert.equal(resident.size, 0);
});
