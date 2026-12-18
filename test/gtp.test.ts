import assert from "node:assert/strict";
import test from "node:test";
import { AnalysisCache } from "../src/ai/cache.js";
import { engineMove } from "../src/ai/decision.js";
import { engineOptions } from "../src/ai/options.js";
import { availableAlgorithms, readEngine } from "../src/ai/settings.js";
import { pass } from "../src/core/move.js";
import { goRectangle, standardGo } from "../src/games/go/config.js";
import { gtpCompatibility } from "../src/games/go/gtp/compatibility.js";
import { kataSnapshot } from "../src/games/go/gtp/analysis.js";
import { readGtpCapabilities } from "../src/games/go/gtp/capabilities.js";
import { kataGoMove } from "../src/games/go/gtp/katago.js";
import { Gtp } from "../src/games/go/gtp/protocol.js";
import { gtpMove } from "../src/games/go/gtp/turn.js";
import { placeStone } from "../src/games/go/move.js";
import { requestSearch } from "../src/match/engine.js";
import { MatchSession } from "../src/match/session.js";

const settings = { algorithm: "gtp", engineId: "cpu", modelId: "test", visits: 8 } as const;

test("Go offers GTP only on the server and checks the resolved grid independently of its embedding", () => {
  const session = new MatchSession({ game: "go", rules: standardGo(3) }, "Grid");
  const { info } = session.game;
  assert.ok(availableAlgorithms(info, "server").includes("gtp"));
  assert.ok(!availableAlgorithms(info, "browser").includes("gtp"));
  assert.ok(!availableAlgorithms({ id: "chess", samplers: [] }, "server").includes("gtp"));
  assert.throws(() => readEngine(settings, "terminal"), /server/);
  assert.throws(() => readEngine(settings, "server", engineOptions(session, [], {})), /unavailable/);
  const { board } = info;
  const rules = standardGo(3);
  const shuffle = [4, 8, 3, 2, 0, 5, 6, 7, 1];
  const rotated = {
    ...board,
    vertices: shuffle.map(i => ({ ...board.vertices[i], position: [0, i, 1] })),
    neighbors: shuffle.map(i => board.neighbors[i].map(j => shuffle.indexOf(j))),
    edges: board.edges.map(([i, j]) => [shuffle.indexOf(i), shuffle.indexOf(j)] as const),
  };
  const { grid } = gtpCompatibility(rules, rotated);
  assert.ok(grid);
  assert.equal(grid.points[0], "B2");
  assert.equal(new Set(grid.points).size, 9);
  const extra = { ...board, neighbors: board.neighbors.map((row, i) => i === 1 || i === 7 ? [...row, 8 - i] : row) };
  assert.match(gtpCompatibility(rules, extra).error!, /rectangular/);
  const setup = [1, 2, 0, 1, 2, 0, 0, 0, 0];
  assert.ok(gtpCompatibility({ ...rules, setup }, board).grid);
  setup[6] = 2;
  assert.match(gtpCompatibility({ ...rules, setup }, board).error!, /liberty/);
  for (const invalid of [{ forcedPassOnly: true }, { allowSuicide: true }, { maxPlies: 20 }, { komi: [0, 6.1] },
    { scoreRule: "territory" as const }, { turns: [...rules.turns, rules.turns[0]] }, { globalLimits: [1, null] }]) {
    assert.ok(gtpCompatibility({ ...rules, ...invalid }, board).error);
  }
});

test("KataGo receives the selected branch, setup and rules and must return a legal move", async () => {
  const rules = { ...standardGo(9, goRectangle(9, 5)), setup: [2, ...Array(44).fill(0)],
    koRule: "positional" as const, komi: [1, 6.5] };
  const session = new MatchSession({ game: "go", rules }, "Branches");
  const live = session.submit(0, placeStone(9, 1));
  const node = session.variation(session.variation(0, placeStone(8, 1)), pass);
  const request = requestSearch<"gtp">("branch", session, node, settings);
  const position = { game: session.game, node };
  const commands: string[] = [];
  const gtp = new Gtp({ async exchange(line, receive) {
    const id = commands.length + 1;
    assert.ok(line.startsWith(id + " "));
    const command = line.slice(line.indexOf(" ") + 1);
    commands.push(command);
    assert.equal(receive("=" + id + " " + (id === 1 ? "2" : command.startsWith("genmove") ? "j5" : ""), assert.fail), false);
    assert.equal(receive("", assert.fail), true);
  } });
  const report = await gtpMove(position, request, turn => kataGoMove(gtp, turn));
  assert.ok("choice" in report && !report.evaluation);
  assert.deepEqual(report.choice.move, placeStone(44, 1));
  assert.equal(session.head, live);
  assert.deepEqual(commands, [
    "protocol_version", "rectangular_boardsize 9 5", "clear_board",
    "kata-set-rules " + JSON.stringify({ ko: "POSITIONAL", scoring: "AREA", suicide: false, tax: "NONE",
      hasButton: false, whiteHandicapBonus: "0", friendlyPassOk: false }),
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
  const node = session.submit(0, placeStone(4, 1));
  const request = requestSearch<"gtp">("test", session, node, settings);
  const caps = readGtpCapabilities({ gtp_list_commands: ["kata-search_analyze"], evaluation: ["visits", "scoreLead", "pv", "ownership"] });
  const info = "info move A3 winrate 0.6 visits 6 scoreLead 1.25 prior 0.7 pv A3 C1 pass " +
    "info move C1 visits 6 isSymmetryOf A3 pv C1 rootInfo scoreLead -0.5 visits 8 winrate 0.4";
  const { evaluation } = kataSnapshot(info + " ownership 1 0 0 0 0 0 0 0 -0.5", caps.evaluation, 9);
  const { game } = session;
  const report = await gtpMove({ game, node }, request, async () => ({ move: "pass", evaluation }));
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
    { settings: { ...settings, modelId: "other" } }, { settings: { ...settings, visits: 9 } }]) {
    assert.equal(cache.get({ ...key, ...changed }), undefined);
  }
});
