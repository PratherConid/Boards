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
  let starts = 0, loads = 0, closes = 0;
  const inference = new ServerInference({ device: "cuda:1" }, async (_, device, lanes) => {
    starts++;
    assert.equal(device, "cuda:1");
    assert.equal(lanes, 2);
    return {
      running: true,
      async load(_, bytes) {
        loads++;
        started();
        await ready;
        assert.equal(bytes, file.bytes);
        return {
          async predict(input) {
            return JSON.stringify({ sites: JSON.parse(input).degree, extras: [0], pairwiseAhead: [0.65, 0, 0.35] });
          },
        };
      },
      async close() { closes++; },
    };
  });
  const review = spawnAgent(engines, inference), play = spawnAgent(engines, inference);
  try {
    inference.warmup();
    const cancelled = review.search(task);
    await Promise.race([loading, cancelled]);
    review.stop();
    assert.equal(await cancelled, undefined);
    const replacement = review.search({ ...task, operation: "review" });
    const turn = play.search({ ...task, operation: "play" });
    finish();
    const [analysis, move] = await Promise.all([replacement, turn]);
    assert.equal(analysis?.evaluation?.visits, settings.visits);
    assert.ok(move && "choice" in move);
    assert.deepEqual(move.evaluation, analysis?.evaluation);
    assert.equal(loads, 1);
  } finally {
    finish();
    review.stop();
    play.stop();
    await inference.close();
    await engines.close();
  }
  assert.equal(starts, 1);
  assert.equal(closes, 1);
});

test("one worker replaces idle weights and leaves the other lane's model pinned", async () => {
  const [a, b, c] = [0.1, 0.2, 0.3].map(bias => testCheckpoint(bias));
  const resident = new Map<number, Uint8Array>();
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  let starts = 0;
  const inference = new ServerInference({ device: "cpu" }, async () => {
    starts++;
    return {
      running: true,
      async load(slot, bytes) {
        resident.set(slot, bytes);
        return { async predict(input) { if (bytes === a.bytes) await held; return input; } };
      },
      async close() { resident.clear(); },
    };
  });
  const signal = new AbortController().signal;
  try {
    const first = inference.predict(a, "first", signal);
    await inference.predict(b, "second", signal);
    await inference.predict(c, "third", signal);
    assert.deepEqual([...resident.values()], [a.bytes, c.bytes]);
    assert.equal(starts, 1);
    release();
    assert.equal(await first, "first");
  } finally {
    release();
    await inference.close();
  }
  assert.equal(resident.size, 0);
});

test("same-model calls overlap and a lost worker invalidates all its slots", { timeout: 5_000 }, async () => {
  const a = testCheckpoint(0.1), b = testCheckpoint(0.2);
  const signal = new AbortController().signal;
  let starts = 0, loads = 0, release!: () => void, crash!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  const inference = new ServerInference({ device: "cpu" }, async () => {
    starts++;
    let running = true;
    crash = () => { running = false; };
    return {
      get running() { return running; },
      async load() {
        loads++;
        return {
          async predict(input) {
            if (input === "slow") await held;
            if (input === "fast") release();
            return input;
          },
        };
      },
      async close() {},
    };
  });
  try {
    const pair = ["slow", "fast"].map(input => inference.predict(a, input, signal));
    assert.deepEqual(await Promise.all(pair), ["slow", "fast"]);
    assert.equal(loads, 1);
    await inference.predict(b, "other", signal);
    crash();
    await Promise.all([inference.predict(a, "a", signal), inference.predict(b, "b", signal)]);
    assert.equal(starts, 2);
    assert.equal(loads, 4);
  } finally {
    release();
    await inference.close();
  }
});
