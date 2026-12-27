import assert from "node:assert/strict";
import test from "node:test";
import { WorkerGame } from "../src/ai/native.js";
import { AnalysisCache } from "../src/ai/cache.js";
import { engineMove } from "../src/ai/decision.js";
import { engineOptions } from "../src/ai/options.js";
import { availableAlgorithms, describeEngine, effectiveEngine, readEngine } from "../src/ai/settings.js";
import { pass } from "../src/core/move.js";
import { standardGo, type GoConfig } from "../src/games/go/config.js";
import { gtpPositionIssue, inspectGtpGame } from "../src/games/go/gtp/compatibility.js";
import { kataSnapshot } from "../src/games/go/gtp/analysis.js";
import { resolveGtpCapabilities } from "../src/games/go/gtp/capabilities.js";
import { prepareGtpSearch } from "../src/games/go/gtp/commands.js";
import { installGtp } from "../src/games/go/gtp/installation.js";
import { Gtp } from "../src/games/go/gtp/protocol.js";
import { gtpMove } from "../src/games/go/gtp/turn.js";
import { placeStone } from "../src/games/go/move.js";
import { requestSearch } from "../src/match/engine.js";
import { MatchSession } from "../src/match/session.js";
import { extendedGtp, plainGtp, tunableGtp } from "./gtp-fixture.js";

const settings = { algorithm: "gtp", engineId: "cpu", modelId: "test", visits: 8 } as const;

test("Go offers GTP only on the server and checks the resolved grid independently of its embedding", () => {
  const session = new MatchSession({ game: "go", rules: standardGo(3) }, "Grid");
  const { info } = session.game;
  assert.ok(availableAlgorithms(info, "server").includes("gtp"));
  assert.ok(!availableAlgorithms(info, "browser").includes("gtp"));
  assert.ok(!availableAlgorithms({ id: "chess", samplers: [] }, "server").includes("gtp"));
  assert.throws(() => readEngine(settings, "terminal"), /server/);
  assert.throws(() => readEngine(settings, "server", engineOptions(session.game, [], {})), /unavailable/);
  const { board } = info;
  assert.ok(session.config.game === "go");
  const rules = standardGo(3);
  function inspect(changes: Partial<GoConfig>) {
    const resolved = new MatchSession({ game: "go", rules: { ...rules, ...changes } }, "Setup");
    return inspectGtpGame(resolved.game.info.metadata);
  }
  const shuffle = [4, 8, 3, 2, 0, 5, 6, 7, 1];
  const rotated = {
    ...board,
    vertices: shuffle.map(i => ({ ...board.vertices[i], position: [0, i, 1] })),
    edges: board.edges.map(([i, j]) => [shuffle.indexOf(i), shuffle.indexOf(j)] as const),
  };
  const { grid } = inspect({ board: rotated });
  assert.ok(grid);
  assert.equal(grid.points[0], "B2");
  assert.equal(new Set(grid.points).size, 9);
  const extra = { ...board, edges: [...board.edges, [1, 7] as const] };
  assert.match(inspect({ board: extra }).error!, /rectangular/);
  const setup = [1, 2, 0, 1, 2, 0, 0, 0, 0];
  assert.ok(inspect({ setup }).grid);
  setup[6] = 2;
  assert.match(inspect({ setup }).error!, /liberty/);
  const scoring = [{ ...rules.scoring[0], captures: [[0, 0], [0, 0.5]] }, rules.scoring[1]];
  assert.match(inspect({ scoring }).error!, /scoring weights/);
  for (const invalid of [{ forcedPassOnly: true }, { maxPlies: 20 },
    { turns: [...rules.turns, rules.turns[0]] }, { globalLimits: [1, null] }]) {
    assert.ok(inspect(invalid).error);
  }
});

test("eligibility and settings depend on the chosen installation, including fixed rules and optional resources", () => {
  const session = new MatchSession({ game: "go", rules: standardGo(9) }, "Grid");
  const plain = resolveGtpCapabilities(plainGtp).capabilities;
  const extended = resolveGtpCapabilities(extendedGtp).capabilities;
  const external = { gtp: [
    { id: "plain", name: "Plain", capabilities: plain },
    { id: "cpu", name: "CPU", capabilities: extended, models: [{ id: "test", name: "test" }] },
  ] };
  const available = engineOptions(session.game, [], external);
  const basic = { algorithm: "gtp", engineId: "plain" } as const;
  assert.deepEqual(readEngine(basic, "server", available), basic);
  assert.equal(describeEngine([], basic, external), "GTP Engines · Plain");
  assert.deepEqual(readEngine(settings, "server", available), settings);
  for (const extra of [{ visits: 3 }, { modelId: "test" }, { gnuGoLevel: 0 }, { gnuGoMonteCarlo: true }]) {
    assert.throws(() => readEngine({ ...basic, ...extra }, "server", available));
  }
  const changed = new MatchSession({ game: "go", rules: { ...standardGo(9), koRule: "simple" } }, "Ko");
  const options = engineOptions(changed.game, [], external);
  assert.throws(() => readEngine(basic, "server", options), /ko/);
  assert.equal(effectiveEngine(basic, options).algorithm, "mcts");
  assert.equal(effectiveEngine(settings, options), settings);
  assert.ok(session.config.game === "go");
  const position = inspectGtpGame(session.game.info.metadata).position!;
  for (const change of [{ width: 13 }, { width: 12, height: 12 }, { initial: ["B C3"] }]) {
    assert.ok(gtpPositionIssue({ ...position, ...change }, plain));
    assert.equal(gtpPositionIssue({ ...position, ...change }, extended), undefined);
  }
  assert.equal(gtpPositionIssue({ ...position, komi: 6.1 }, plain), undefined);
  for (const change of [{ komi: 6.1 }, { komi: 401 }, { width: 20 }, { suicide: true }, { scoring: "territory" as const }]) {
    assert.ok(gtpPositionIssue({ ...position, ...change }, extended));
  }
});

test("GTP launch options follow capabilities, board size and the process reuse key", () => {
  assert.throws(() => resolveGtpCapabilities({ ...plainGtp, "gnu-go-level": 10 }), /boolean/);
  assert.throws(() => resolveGtpCapabilities({ ...plainGtp, "gnu-go-mc-games-per-level": true }), /requires/);
  const engine = installGtp({
    info: { id: "other", name: "Other" },
    launch: () => ({ executable: "other", cwd: ".", args: ["--mode", "gtp"] }),
  }, tunableGtp);
  const game = (size: number) => new MatchSession({ game: "go", rules: standardGo(size) }, "Grid");
  const options = (size: number) => engineOptions(game(size).game, [], { gtp: [engine.info] });
  const small = options(9), large = options(13);
  const base = { algorithm: "gtp", engineId: "other", gnuGoLevel: 0, gnuGoMonteCarlo: false } as const;
  const mc = { ...base, gnuGoLevel: 4, gnuGoMonteCarlo: true, gnuGoMcGamesPerLevel: 250 };
  assert.deepEqual(readEngine(base, "server", large), base);
  assert.deepEqual(readEngine(mc, "server", small), mc);
  assert.throws(() => readEngine(mc, "server", large), /9×9/);
  for (const extra of [{ gnuGoLevel: -1 }, { gnuGoLevel: 11 }, { gnuGoLevel: 1.5 }, { gnuGoMonteCarlo: "yes" },
    { gnuGoMonteCarlo: false }, { gnuGoMcGamesPerLevel: 0 }, { gnuGoMcGamesPerLevel: 100001 }]) {
    assert.throws(() => readEngine({ ...mc, ...extra }, "server", small));
  }
  const turn = { ...small.gtp!.position!, game: "go", operation: "play", color: "B", moves: [] } as const;
  const ordinary = engine.task({ ...turn, settings: base });
  const enabled = engine.task({ ...turn, settings: mc });
  assert.deepEqual(ordinary.launch().args, ["--mode", "gtp", "--level", "0"]);
  assert.deepEqual(enabled.launch().args, ["--mode", "gtp", "--level", "4", "--monte-carlo", "--mc-games-per-level", "250"]);
  for (const settings of [{ ...mc, gnuGoLevel: 5 }, { ...mc, gnuGoMcGamesPerLevel: 251 }, { ...base, gnuGoLevel: 4 }]) {
    assert.notEqual(engine.task({ ...turn, settings }).key, enabled.key);
  }
  assert.throws(() => engine.task({ ...turn, ...large.gtp!.position!, settings: mc }), /9×9/);
});

test("GTP extensions replay the selected branch, setup and rules and must return a legal move", async () => {
  const rules = { ...standardGo(9, 5), setup: [2, ...Array(44).fill(0)],
    koRule: "positional" as const, komi: [1, 6.5] };
  const session = new MatchSession({ game: "go", rules }, "Branches");
  const live = session.submit(0, placeStone(9, 1)).node;
  const node = session.variation(session.variation(0, placeStone(8, 1)), pass);
  const request = requestSearch<"gtp">("branch", session, node, settings);
  const position = new WorkerGame().sync(request).turn();
  const commands: string[] = [];
  const gtp = new Gtp({ async exchange(line, receive) {
    const id = commands.length + 1;
    assert.ok(line.startsWith(id + " "));
    const command = line.slice(line.indexOf(" ") + 1);
    commands.push(command);
    assert.equal(receive("=" + id + " " + (id === 1 ? "2" : command.startsWith("genmove") ? "j5" : ""), assert.fail), false);
    assert.equal(receive("", assert.fail), true);
  } });
  const plan = resolveGtpCapabilities(extendedGtp);
  const report = await gtpMove(position, request, turn => prepareGtpSearch(plan, turn)(gtp));
  assert.ok("choice" in report && !report.evaluation);
  assert.deepEqual(report.choice.move, placeStone(44, 1));
  assert.equal(session.head, live);
  const rulesCommand = "kata-set-rules ";
  const parsed = commands.map(line => line.startsWith(rulesCommand) ? JSON.parse(line.slice(rulesCommand.length)) : line);
  assert.deepEqual(parsed, [
    "protocol_version", "rectangular_boardsize 9 5", "clear_board",
    { ko: "POSITIONAL", scoring: "AREA", suicide: false, tax: "NONE",
      hasButton: false, whiteHandicapBonus: "0", friendlyPassOk: false },
    "komi 5.5", "set_position W A1", "play B J1", "play W pass",
    "kata-set-param maxVisits 8", "kata-set-param maxTime 60", "genmove B",
  ]);
  assert.deepEqual(engineMove(await gtpMove(position, request, async () => ({ move: "PASS" })), settings), pass);
  for (const reply of ["J1", "A1", "I3", "resign", "C4\nplay W D3"]) {
    await assert.rejects(gtpMove(position, request, async () => ({ move: reply })));
  }
  const confused = new Gtp({ async exchange(_, receive) { receive("=2 B2", assert.fail); } });
  await assert.rejects(confused.command("genmove B"), /out-of-order/);
});

test("GTP evaluations use the acting seat, actual grid order and declared fields, never the cached move", async () => {
  const session = new MatchSession({ game: "go", rules: standardGo(3) }, "Review");
  const { node } = session.submit(0, placeStone(4, 1));
  const settings = { algorithm: "gtp", engineId: "time-only" } as const;
  const request = requestSearch<"gtp">("test", session, node, settings);
  // The engine can report visits without allowing the caller to set them.
  const plan = resolveGtpCapabilities({
    rules: plainGtp.rules, gtp_list_commands: [...plainGtp.gtp_list_commands, "kata-set-param", "kata-search_analyze"],
    kata_set_params: ["maxTime"], evaluation: ["visits", "scoreLead", "pv", "ownership"],
  });
  const caps = plan.capabilities;
  assert.equal(caps.visits, false);
  const info = "info move A3 winrate 0.6 visits 6 scoreLead 1.25 prior 0.7 pv A3 C1 pass " +
    "info move C1 visits 6 isSymmetryOf A3 pv C1 rootInfo scoreLead -0.5 visits 8 winrate 0.4";
  const commands: string[] = [];
  const gtp = new Gtp({ async exchange(line, receive) {
    const [id, command] = line.split(" ");
    commands.push(line.slice(id.length + 1));
    receive("=" + id + (command === "protocol_version" ? " 2" : ""), assert.fail);
    if (command === "kata-search_analyze") {
      receive(info + " ownership 1 0 0 0 0 0 0 0 -0.5", assert.fail);
      receive("play pass", assert.fail);
    }
    receive("", assert.fail);
  } });
  const { game } = session;
  const report = await gtpMove(new WorkerGame().sync(request).turn(), { ...request, includeOwnership: true }, turn => prepareGtpSearch(plan, turn)(gtp));
  assert.deepEqual(commands.filter(command => command.startsWith("kata-")), [
    "kata-set-param maxTime 60", "kata-search_analyze W minmoves 1 maxmoves 10 rootInfo true ownership true",
  ]);
  assert.deepEqual(engineMove(report, settings), pass);
  const review = report.evaluation!;
  assert.equal(review.visits, 8);
  assert.equal(review.scoreLead, -0.5);
  assert.equal("winrate" in review, false);
  assert.equal("prior" in review.candidates[0], false);
  assert.deepEqual(review.candidates[0].move, placeStone(6, 2));
  assert.deepEqual(review.candidates[0].pv, ["A3", "C1", "Pass"]);
  assert.deepEqual(review.ownership!.points, [null, null, [0, .75], null, null, null, [1, 1], null, null]);
  assert.throws(() => kataSnapshot(info + " ownership 1 0", caps.evaluation, 9), /dimensions/);
  assert.throws(() => kataSnapshot("info move A3 visits NaN", caps.evaluation, 9), /value/);
  const cache = new AnalysisCache();
  const key = { game, node, settings, host: "server", prefix: [], serverVersion: "a" } as const;
  cache.put(key, report);
  assert.equal(cache.get(key), review);
  assert.equal(cache.reusable(key), undefined);
  for (const changed of [{ node: session.variation(0, placeStone(2, 1)) }, { serverVersion: "b" },
    { settings: { ...settings, modelId: "other" } }, { settings: { ...settings, visits: 9 } },
    { settings: { ...settings, gnuGoLevel: 0 } }, { settings: { ...settings, gnuGoMonteCarlo: true } }]) {
    assert.equal(cache.get({ ...key, ...changed }), undefined);
  }
});
