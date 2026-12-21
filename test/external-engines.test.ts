import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import type { ChosenMove, Review } from "../src/ai/protocol.js";
import { remoteSearch, type RemoteUpdate } from "../src/ai/remote.js";
import { standardGo } from "../src/games/go/config.js";
import { Gtp } from "../src/games/go/gtp/protocol.js";
import { requestSearch } from "../src/match/engine.js";
import type { OnlineMatchView } from "../src/match/protocol.js";
import { MatchSession } from "../src/match/session.js";
import { discoverEngines } from "../src/server/external-engines/discovery.js";
import { EnginePool, type EngineTask } from "../src/server/external-engines/pool.js";
import { EngineRegistry } from "../src/server/external-engines/registry.js";
import { extendedGtp, launch, plainGtp, registryAt } from "./gtp-fixture.js";
import { serverFixture } from "./server-fixture.js";
import { workDirectory } from "./work-directory.js";

test("passive discovery shares model directories, rejects unsafe manifests and exposes only aliases and IDs", async t => {
  const work = await workDirectory("engines");
  t.after(work.remove);
  const warnings = t.mock.method(console, "warn", () => {});
  const models = join(work.path, "shared");
  await mkdir(join(models, "nested"), { recursive: true });
  await writeFile(join(models, "a.bin.gz"), "one");
  await writeFile(join(models, "nested", "b.txt"), "two");
  await writeFile(join(models, "nested", "duplicate.bin"), "one");
  await writeFile(join(models, "boards.onnx"), "ignored");

  async function install(id: string, extra = {}) {
    const directory = join(work.path, id);
    await mkdir(directory);
    await writeFile(join(directory, "private.exe"), "not an executable", { mode: 0o755 });
    await writeFile(join(directory, "private.cfg"), "settings");
    await writeFile(join(directory, "engine.json"), JSON.stringify({
      id, name: id.toUpperCase(), protocol: "gtp", executable: "private.exe",
      config: "private.cfg", models: { directory: "shared", extensions: [".bin.gz", ".bin", ".txt"] },
      args: ["--cfg={config}", "--network", "{model}"], capabilities: extendedGtp, ...extra,
    }));
  }
  await install("cpu");
  await install("chess", { id: "cpu", protocol: "uci", args: undefined, config: undefined, models: undefined,
    capabilities: undefined });
  await install("gpu", { capabilities: {
    ...plainGtp, gtp_list_commands: [...plainGtp.gtp_list_commands, "kata-genmove_analyze", "private-command"], evaluation: ["visits"],
  } });
  await install("plain", { args: undefined, config: undefined, models: undefined, capabilities: plainGtp });
  await install("boolean", { capabilities: { gtp_list_commands: true } });
  await install("inject", { capabilities: { gtp_list_commands: ["genmove\nquit"] } });
  await install("inconsistent", { capabilities: { ...plainGtp, evaluation: ["scoreLead"] } });
  await install("missing", { capabilities: { ...plainGtp, gtp_list_commands: ["genmove"] } });
  await install("fixed", { capabilities: { ...plainGtp, rules: extendedGtp.rules } });
  await install("params", { capabilities: { ...plainGtp, kata_set_params: ["maxVisits"] } });
  await install("no-model", { models: undefined });
  await install("no-args", { args: [] });
  await install("escape", { executable: "../gpu/private.exe" });
  await install("unknown", { protocol: "constructor" });
  await install("duplicate", { id: "cpu" });
  const registry = discoverEngines(work.path);
  t.after(() => registry.close());
  const engines = registry.catalog.go.gtp!;
  assert.deepEqual(registry.catalog.chess.uci?.map(engine => engine.id), ["cpu"]);
  assert.equal(registry.catalog.go.uci, undefined);
  assert.equal(registry.catalog.chess.gtp, undefined);
  assert.deepEqual(engines.map(e => e.id), ["cpu", "gpu", "plain"]);
  assert.equal(engines[0].capabilities.analysis, false);
  assert.equal(engines[1].capabilities.analysis, true);
  assert.equal(engines[1].capabilities.visits, false);
  assert.equal(engines[2].models, undefined);
  assert.deepEqual(engines[0].models, engines[1].models);
  const files = engines[0].models!;
  assert.deepEqual(files.map(m => m.name), ["a.bin.gz", "b.txt"]);
  assert.match(files[0].id, /^[a-f0-9]{64}$/);
  assert.doesNotMatch(JSON.stringify(registry.catalog), /private|shared|nested|executable|config|gtp_list_commands|kata-/);
  assert.equal(warnings.mock.callCount(), 11);
  await writeFile(join(models, "a.bin.gz"), "different model");
  const settings = { algorithm: "gtp", engineId: "cpu", modelId: files[0].id, visits: 5 } as const;
  await assert.rejects(registry.run({
    game: "go", settings, operation: "play", width: 9, height: 9, ko: "simple", scoring: "area", suicide: false,
    komi: 6.5, initial: [], moves: [], color: "B",
  }, new AbortController().signal), /file changed/);
});

test("a fixed-rules GTP executable plays without any extensions, model or visit setting", async t => {
  const { request } = await serverFixture(t, undefined, () => registryAt(import.meta.dirname));
  const config = { game: "go", rules: standardGo(9) } as const;
  const session = new MatchSession(config, "Plain GTP");
  const settings = { algorithm: "gtp", engineId: "plain" } as const;
  const body = () => remoteSearch(requestSearch("plain", session, session.head, settings));
  const first = (await request<{ report: ChosenMove }>("/ai", body())).data.report;
  assert.equal(first.evaluation, undefined);
  session.submit(0, first.choice.move);
  const next = (await request<{ report: ChosenMove }>("/ai", { ...body(), operation: "play" })).data.report;
  assert.deepEqual(next.choice.move.fields, {});
  for (const bad of [{ settings: { ...settings, visits: 3 } }, { settings: { ...settings, modelId: "test" } },
    { config: { ...config, rules: { ...config.rules, koRule: "positional" } } }, { operation: "continuous" }]) {
    await request("/ai", { ...body(), ...bad }, {}, 400);
  }
  // Reject unsupported operations and settings before replaying even the first event.
  const beforeReplay = async (overrides: object) => (await request<{ error: string }>("/ai", {
    ...body(), line: [{ kind: "invalid" }], ...overrides,
  }, {}, 400)).data.error;
  assert.match(await beforeReplay({ operation: "play", prefix: [0] }), /Finish or cancel/);
  assert.match(await beforeReplay({ settings: {
    ...settings, engineId: "tunable", gnuGoMonteCarlo: false, gnuGoMcGamesPerLevel: 1,
  } }), /Monte Carlo/);
});

test("an expired waiter cannot interrupt a running engine, cancellation retires it, and reuse is keyed", { timeout: 10_000 }, async t => {
  const pool = new EnginePool();
  const work = await workDirectory("engines");
  t.after(async () => { await pool.close(); await work.remove(); });
  let launches = 0;
  const task: EngineTask<string> = {
    key: "first", launch() { launches++; return launch(work.path); },
    run: process => new Gtp(process).command("protocol_version"),
  };
  const active = new AbortController();
  const signal = new AbortController().signal;
  let ready!: () => void;
  const started = new Promise<void>(resolve => { ready = resolve; });
  const until = Date.now() + 5000;
  const stopped = assert.rejects(pool.run({ ...task, async run(process) {
    await task.run(process);
    ready();
    return new Gtp(process).command("hold");
  } }, active.signal, until), /stopped/);
  await started;
  await assert.rejects(pool.run(task, signal, Date.now() + 40), /deadline/);
  const pending = pool.run(task, signal, until);
  assert.equal(launches, 1);
  active.abort();
  await stopped;
  assert.equal(await pending, "2");
  assert.equal(await pool.run(task, signal, until), "2");
  assert.equal(launches, 2);
  await pool.run({ ...task, key: "second" }, signal, until);
  assert.equal(launches, 3);
});

test("GTP reviews fail explicitly and online turns record a temporary fallback after an engine crash", { timeout: 15_000 }, async t => {
  const work = await workDirectory("engines");
  t.mock.method(console, "warn", () => {});
  const settings = { algorithm: "gtp", engineId: "cpu", modelId: "test", visits: 4 } as const;
  let installed = true;
  const { request, authenticate, watch, restart } = await serverFixture(t, undefined,
    () => installed ? registryAt(work.path) : new EngineRegistry());
  t.after(work.remove);
  const config = { game: "go", rules: standardGo() } as const;
  const session = new MatchSession(config, "Review");
  const body = () => remoteSearch(requestSearch("go", session, session.head, settings));
  const search = async () => (await request<{ report: ChosenMove }>("/ai", body())).data.report.choice;
  const first = await search();
  session.submit(0, first.move);
  assert.deepEqual((await search()).move.fields, {});
  for (const bad of [{ prefix: [0] }, { actor: 0 }, { operation: "continuous" }, { operation: "kata-analyze" },
    { settings: { ...settings, executable: "private" } },
    { settings: { ...settings, visits: 513 } }, { settings: { ...settings, modelId: "missing" } }]) {
    await request("/ai", { ...body(), ...bad }, {}, 400);
  }
  const crash = { ...settings, visits: 1 };
  await request("/ai", { ...body(), settings: crash }, {}, 400);
  const host = await authenticate("register", "Robin", "host-example-password");
  const setup = { title: "External Go", config, listed: true, seats: [{ engine: crash }, "host"] };
  await request("/matches", { ...setup, config: { game: "othello" } }, host, 400);
  await request("/matches", { ...setup, config: { ...config, rules: { ...config.rules, allowSuicide: true } } }, host, 400);
  const { data } = await request<OnlineMatchView>("/matches", setup, host, 201);
  await watch("/matches/" + data.id, host, async next => {
    let current = await next();
    if (!current.game.head) current = await next();
    assert.equal(current.game.head, 1);
    assert.deepEqual(current.seats[0].engine, { ...crash, fallbackTurns: 1 });
  });
  assert.deepEqual((await search()).move.fields, {});
  installed = false;
  await restart();
  const seat = async () => (await request<OnlineMatchView>("/matches/" + data.id, undefined, host)).data.seats[0].engine;
  assert.deepEqual((await seat())?.fallbackFor, crash);
  installed = true;
  await restart();
  assert.deepEqual(await seat(), { ...crash, fallbackTurns: 1 });
});

test("the same GTP installation can review, stream and play without mixing up evaluation and choice", async t => {
  const capabilities = {
    ...extendedGtp, gtp_list_commands: [...extendedGtp.gtp_list_commands, "kata-search_analyze", "kata-genmove_analyze", "kata-analyze"],
    evaluation: ["visits", "winrate", "scoreLead", "prior", "pv"],
  };
  const { request, root } = await serverFixture(t, undefined, () => registryAt(import.meta.dirname, capabilities));
  const session = new MatchSession({ game: "go", rules: standardGo(9) }, "Analysis");
  const settings = { algorithm: "gtp", engineId: "cpu", modelId: "test", visits: 8 } as const;
  const body = remoteSearch(requestSearch("test", session, 0, settings));
  const review = (await request<{ report: ChosenMove }>("/ai", body)).data.report;
  assert.deepEqual(review.choice.move.fields, {});
  assert.equal(review.evaluation?.winrate, .6);
  assert.equal(review.evaluation?.visits, 8);
  assert.equal(review.evaluation?.scoreLead, -2.5);
  assert.equal(review.evaluation?.candidates[0].prior, .1);
  assert.equal(review.evaluation?.candidates[0].scoreStdev, undefined);
  const response = await fetch(root() + "/ai", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...body, operation: "continuous" }), signal: AbortSignal.timeout(5000),
  });
  const frames = (await response.text()).trim().split("\n").map(line => JSON.parse(line) as RemoteUpdate);
  assert.equal(frames.length, 2);
  assert.ok("progress" in frames[0] && frames[0].progress.visits === 1);
  assert.ok("report" in frames[1] && !("choice" in frames[1].report));
  assert.deepEqual((frames[1].report as Review).evaluation, review.evaluation);
  const play = (await request<{ report: ChosenMove }>("/ai", { ...body, operation: "play" })).data.report;
  assert.deepEqual(play.choice.selections, [40]);
  assert.deepEqual(play.evaluation, review.evaluation);
});
