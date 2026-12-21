import assert from "node:assert/strict";
import test from "node:test";
import { WorkerGame } from "../src/ai/native.js";
import { engineOptions } from "../src/ai/options.js";
import type { ChosenMove } from "../src/ai/protocol.js";
import { remoteSearch } from "../src/ai/remote.js";
import { algorithms, availableAlgorithms, readEngine } from "../src/ai/settings.js";
import { UciAnalysis } from "../src/games/chess/uci/analysis.js";
import { resolveUciCapabilities } from "../src/games/chess/uci/capabilities.js";
import { uciChoice, uciMoves } from "../src/games/chess/uci/moves.js";
import { inspectUciGame, uciPositionIssue } from "../src/games/chess/uci/position.js";
import { requestSearch } from "../src/match/engine.js";
import { MatchSession } from "../src/match/session.js";
import { serverFixture } from "./server-fixture.js";
import { extendedUci, uciRegistry } from "./uci-fixture.js";

const settings = { algorithm: "uci", engineId: "example", limit: "depth", budget: 6 } as const;

test("UCI progress keeps score bounds and ignores diagnostics and undeclared measurements", () => {
  const analysis = new UciAnalysis(["score", "nodes", "pv"], 2);
  assert.ok(analysis.accept("info nodes 123"));
  assert.equal(analysis.accept("info string score cp 99 nodes 88"), false);
  analysis.accept("info depth 8 score cp -67 upperbound pv e2e4");
  analysis.accept("info depth 8 multipv 2 score mate 3 pv g1f3");
  analysis.accept("info depth 9 multipv 1 score cp 43 lowerbound pv g1f3");
  const score = { unit: "centipawns", value: 43, bound: "lower" };
  assert.deepEqual(analysis.snapshot(), { nodes: 123, score, lines: [{ score, pv: ["g1f3"] }] });
});

test("UCI belongs to server chess and only offers options declared by the installation", async t => {
  const session = new MatchSession({ game: "chess" }, "Standard");
  const { info } = session.game;
  assert.ok(availableAlgorithms(info, "server").includes("uci"));
  assert.ok(!availableAlgorithms(info, "browser").includes("uci"));
  assert.ok(!availableAlgorithms({ id: "go", samplers: [] }, "server").includes("uci"));
  assert.throws(() => readEngine(settings, "server", engineOptions(session.game, [], {})), /unavailable/);
  const registry = uciRegistry(import.meta.dirname, {});
  t.after(() => registry.close());
  const installed = registry.catalog.chess;
  const available = engineOptions(session.game, [], installed);
  assert.equal(algorithms.uci.capabilities(installed, settings).preview, "suggestion");
  assert.deepEqual(readEngine(settings, "server", available), settings);
  for (const extra of [{ skillLevel: 0 }, { multiPv: 1 }, { modelId: "a" }, { limit: "nodes\nquit" },
    { budget: 0 }, { budget: 1.5 }, { args: ["quit"] }]) {
    assert.throws(() => readEngine({ ...settings, ...extra }, "server", available));
  }
  const shuffled = new MatchSession({ game: "chess", variant: "chess960", number: 17 }, "960");
  assert.throws(() => readEngine(settings, "server", engineOptions(shuffled.game, [], installed)), /Chess960/);
  assert.throws(() => resolveUciCapabilities({ uci_options: { Hash: 64 } }), /options/);
  assert.throws(() => resolveUciCapabilities({ uci_options: extendedUci.uci_options }), /pv/);
  assert.equal(session.config.game, "chess");
  const position = inspectUciGame(session.config).position!;
  const reply = await registry.run({ game: "chess", ...position, operation: "play", settings, moves: [] },
    AbortSignal.timeout(5000));
  assert.deepEqual(reply, { move: "e2e4" });
});

test("FEN limits belong to an installation and include their endpoints", () => {
  const caps = resolveUciCapabilities({ fen_limits: { max_halfmove_clock: 20, max_fullmove_number: 30, standard_material: true } });
  const position = (counters: string) => ({ fen: "4k3/8/8/8/8/8/8/R3K3 w - - " + counters, chess960: false });
  assert.equal(uciPositionIssue(position("20 30"), caps), undefined);
  assert.match(uciPositionIssue(position("21 30"), caps)!, /halfmove/);
  assert.match(uciPositionIssue(position("0 31"), caps)!, /fullmove/);
  const composed = { fen: "4k3/8/8/8/8/8/PPPPPPPP/QQ2K3 w - - 0 1", chess960: false };
  assert.match(uciPositionIssue(composed, caps)!, /eight pawns/);
  assert.equal(uciPositionIssue(composed, resolveUciCapabilities()), undefined);
  assert.throws(() => resolveUciCapabilities({ fen_limits: { max_fullmove_number: 0 } }), /max_fullmove/);
});

function input(session: MatchSession, node: number) {
  return new WorkerGame().sync(requestSearch("test", session, node, settings)).turn().input;
}

test("UCI round trips special chess moves and verifies proposals without modifying the tree", () => {
  for (const [variant, fen, move] of [
    ["standard", "r3k2r/8/8/8/8/8/8/R3K2R w KQkq - 0 1", "e1g1"],
    ["chess960", "4k3/8/8/8/8/8/8/6KR w H - 0 1", "g1h1"],
    ["standard", "k7/4P3/7K/8/8/8/8/8 w - - 0 1", "e7e8r"],
    ["standard", "4k3/8/8/3pP3/8/8/8/4K3 w - d6 0 2", "e5d6"],
  ] as const) {
    const session = new MatchSession({ game: "chess", variant, fen }, "Special");
    const { game } = session;
    const proposal = uciChoice(input(session, 0), move);
    assert.equal(game.size, 1);
    const node = game.branch(0, proposal.move);
    assert.deepEqual(uciMoves(game.info.board, game.lineTo(node)), [move]);
  }
  const session = new MatchSession({ game: "chess" }, "Standard");
  const { game } = session;
  for (const move of ["e2e5", "e2e4q", "0000", "e2e4\nquit"]) assert.throws(() => uciChoice(input(session, 0), move));
  assert.equal(game.size, 1);
});

test("UCI reviews use the requested branch, reset options and play bestmove independently of the analysis", async t => {
  const { request } = await serverFixture(t, undefined, () => uciRegistry(import.meta.dirname));
  const session = new MatchSession({ game: "chess" }, "Standard");
  const body = remoteSearch(requestSearch("test", session, 0, settings));
  const search = async (overrides = {}) =>
    (await request<{ report: ChosenMove }>("/ai", { ...body, ...overrides })).data.report;
  const review = await search({ settings: { ...settings, skillLevel: 0, multiPv: 2 } });
  assert.deepEqual(review.evaluation?.score, { unit: "centipawns", value: 34 });
  assert.equal(review.evaluation?.depth, 6);
  assert.equal(review.evaluation?.nodes, 130);
  assert.deepEqual(review.evaluation?.candidates.map(c => c.pv), [["e2e4", "e7e5"], ["g1f3"]]);
  assert.deepEqual(review.evaluation?.candidates[1].score, { unit: "mate", value: -3 });
  assert.deepEqual(review.choice.move, uciChoice(input(session, 0), "d2d4").move);
  const other = await search({ operation: "play" });
  assert.equal(other.evaluation?.candidates.length, 1);
  assert.deepEqual(other.choice.move, uciChoice(input(session, 0), "e2e4").move);
  session.submit(0, other.choice.move);
  const branch = session.variation(0, review.choice.move);
  const reply = await search(remoteSearch(requestSearch("test", session, branch, settings)));
  assert.deepEqual(reply.choice.move, uciChoice(input(session, branch), "d7d5").move);
  for (const invalid of [{ config: { game: "chess", checkAttackOnKing: false } },
    { config: { game: "chess", variant: "hexagonal", size: 6 } },
    { settings: { ...settings, skillLevel: 21 } }, { settings: { ...settings, multiPv: 4 } }, { prefix: [0] }]) {
    await request("/ai", { ...body, ...invalid }, {}, 400);
  }
});

test("a UCI process must advertise the ranges its installation promises", async t => {
  const { request } = await serverFixture(t, undefined, () => uciRegistry(import.meta.dirname, {
    uci_options: { "Skill Level": { min: 0, max: 40, default: 20 } },
  }));
  const session = new MatchSession({ game: "chess" }, "Standard");
  const body = remoteSearch(requestSearch("test", session, 0, settings));
  const rejection = await request<{ error: string }>("/ai", body, {}, 400);
  assert.match(rejection.data.error, /Skill Level range/);
});
