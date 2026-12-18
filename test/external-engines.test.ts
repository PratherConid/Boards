import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import type { ChosenMove } from "../src/ai/protocol.js";
import { remoteSearch } from "../src/ai/remote.js";
import { standardGo } from "../src/games/go/config.js";
import { kataGoMove } from "../src/games/go/gtp/katago.js";
import { Gtp } from "../src/games/go/gtp/protocol.js";
import { requestSearch } from "../src/match/engine.js";
import type { OnlineMatchView } from "../src/match/protocol.js";
import { MatchSession } from "../src/match/session.js";
import { discoverEngines } from "../src/server/external-engines/discovery.js";
import { EnginePool, type EngineTask } from "../src/server/external-engines/pool.js";
import { EngineRegistry } from "../src/server/external-engines/registry.js";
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
      id, name: id.toUpperCase(), type: "katago", executable: "private.exe",
      config: "private.cfg", models: "shared", ...extra,
    }));
  }
  await install("cpu");
  await install("gpu");
  await install("escape", { executable: "../gpu/private.exe" });
  await install("unknown", { type: "constructor" });
  await install("duplicate", { id: "cpu" });
  const registry = discoverEngines(work.path);
  t.after(() => registry.close());
  const engines = registry.catalog.go.gtp!;
  assert.deepEqual(engines.map(e => e.id), ["cpu", "gpu"]);
  assert.deepEqual(engines[0].models, engines[1].models);
  assert.deepEqual(engines[0].models.map(m => m.name), ["a.bin.gz", "b.txt"]);
  assert.match(engines[0].models[0].id, /^[a-f0-9]{64}$/);
  assert.doesNotMatch(JSON.stringify(registry.catalog), /private|shared|nested|executable|config/);
  assert.equal(warnings.mock.callCount(), 3);
  await writeFile(join(models, "a.bin.gz"), "different model");
  const settings = { algorithm: "gtp", engineId: "cpu", modelId: engines[0].models[0].id, visits: 5 } as const;
  await assert.rejects(registry.run({
    game: "go", settings, width: 9, height: 9, ko: "simple", komi: 6.5, initial: [], moves: [], color: "B",
  }, new AbortController().signal), /file changed/);
});

// A tiny stand-in for an installed process. Exercise actual pipes and process
// termination on every platform without bundling a binary or neural weights.
const script = String.raw`
let occupied, visits;
require("node:readline").createInterface({ input: process.stdin }).on("line", line => {
  const [id, cmd, a, b] = line.split(" ");
  if (cmd === "hold") return;
  if (cmd === "clear_board") occupied = false;
  if (cmd === "play" && b === "D4") occupied = true;
  if (cmd === "kata-set-param" && a === "maxVisits") visits = Number(b);
  if (cmd === "genmove" && visits === 1) process.exit(1);
  const answer = cmd === "protocol_version" ? "2" : cmd === "genmove" ? (occupied ? "pass" : "D4") : "";
  process.stdout.write("=" + id + " " + answer + "\r\n\r\n");
});`;
const launch = (cwd: string) => ({ cwd, executable: process.execPath, args: ["-e", script] });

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
  const registry = () => new EngineRegistry([{
    game: "go", algorithm: "gtp", info: { id: "cpu", name: "CPU", type: "katago", models: [{ id: "test", name: "Test" }] },
    task: turn => ({ key: "cpu", launch: () => launch(work.path), run: child => kataGoMove(new Gtp(child), turn) }),
  }]);
  let installed = true;
  const { request, authenticate, watch, restart } = await serverFixture(t, undefined,
    () => installed ? registry() : new EngineRegistry());
  t.after(work.remove);
  const config = { game: "go", rules: standardGo() } as const;
  const session = new MatchSession(config, "Review");
  const body = () => remoteSearch(requestSearch("go", session, session.head, settings));
  const search = async () => (await request<{ report: ChosenMove }>("/ai", body())).data.report.choice;
  const first = await search();
  session.submit(0, first.move);
  assert.deepEqual((await search()).move.fields, {});
  for (const bad of [{ prefix: [0] }, { actor: 0 }, { settings: { ...settings, executable: "private" } },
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
