import { testCheckpoint } from "./ai-fixture.js";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";
import { BoardBuilder as NativeBuilder, Engine as NativeEngine } from "#engine";
import { BoardBuilder as WebBuilder, Engine as WebEngine, initSync } from "#wasm";
import { clegFontNames } from "../src/core/cleg/font-names.js";
import { compileClegBoard } from "../src/core/cleg/index.js";
import { GameTree } from "../src/core/game-tree.js";
import { lineClient } from "../src/engine/transport.js";
import { standardGo } from "../src/games/go/config.js";
import { othelloRules } from "../src/games/othello/rules.js";
import { MatchSession } from "../src/match/session.js";
import { RandomSelfPlay } from "../src/match/self-play.js";

initSync({ module: readFileSync(new URL("../engine/boards_bg.wasm", import.meta.url)) });

function bindings(t: test.TestContext, native: InstanceType<typeof NativeEngine>, web: WebEngine | WebBuilder) {
  t.after(() => web.free());
  return (request: object, label?: string) => {
    const input = JSON.stringify(request);
    const reply = JSON.parse(native.request(input));
    assert.deepEqual(JSON.parse(web.request(input)), reply, label);
    return reply;
  };
}

test("native and WebAssembly bindings agree on every bundled Cleg preset", t => {
  const native = new NativeBuilder(), web = new WebBuilder();
  const query = bindings(t, native, web);
  const dir = new URL("../../public/board_presets/", import.meta.url);
  const files = readdirSync(dir).filter(name => name.endsWith(".cleg"));
  assert.ok(files.length);
  for (const name of files) {
    const source = readFileSync(new URL(name, dir), "utf8");
    const request = { op: "cleg", source, seed: 314 };
    let reply = query(request, name);
    const loaded = new Set<string>();
    while (reply.Ok?.font) {
      const font = reply.Ok.font;
      assert.ok(clegFontNames.includes(font) && !loaded.has(font), name);
      loaded.add(font);
      const bytes = readFileSync(new URL(`../fonts/cleg/${font}.ttf`, dir));
      native.registerFont(font, bytes);
      web.registerFont(font, bytes);
      reply = query(request, name);
    }
    assert.ok(reply.Ok?.vertices.length, `${name} ${reply.Err ?? "was empty"}`);
  }
  const board = query({ op: "cleg", source: "rectB(3, 3)", seed: 0 }).Ok;
  assert.deepEqual(query({ op: "clegFaces", board, source: "(rpkn 2 (all quad))", seed: 1 }).Ok,
    [[3, 4, 7, 6], [1, 2, 5, 4]]);
});

test("native and WebAssembly bindings agree on Othello branches and invalid requests", t => {
  const query = bindings(t, new NativeEngine(), new WebEngine());
  const config = { game: "othello", dimensions: { width: 5, height: 9 } };
  const { root, board } = query({ op: "init", config }).Ok;
  assert.equal(board.vertices.length, 45);
  assert.ok(query({ op: "view" }).Err);
  const position = root.handle;
  const { finish, vertices } = query({ op: "inspect", position, actions: [] }).Ok;
  const play = (move: object, parent = position) => query({ op: "apply", position: parent, event: { kind: "move", actor: 0, move } });
  // High bits must never alias a legal vertex or the root on wasm32.
  for (const id of [2 ** 32 + vertices[0], "18446744073709551615"]) {
    assert.ok(query({ op: "decode", position, actions: [id, finish] }).Err);
    assert.ok(play({ fields: { at: { kind: "vertex", id } } }).Err);
  }
  assert.ok(query({ op: "view", position: 2 ** 32 }).Err);
  assert.ok(query({ op: "apply", position, event: { kind: "timeout", actor: 1 } }).Err);
  const sampled = query({ op: "randomMove", position, seed: 0xffffffff }).Ok;
  assert.ok(vertices.includes(sampled.fields.at.id));
  for (const site of vertices.slice(0, 2)) {
    const { move } = query({ op: "decode", position, actions: [site, finish] }).Ok;
    const child = play(move).Ok.position;
    assert.deepEqual(child.status, { kind: "decision", actor: 1 });
    assert.ok(play(move, child.handle).Err);
    assert.deepEqual(query({ op: "view", position: child.handle }).Ok.scores, [4, 1]);
  }
  assert.deepEqual(query({ op: "view", position }).Ok.scores, [2, 2]);
});

test("native and WebAssembly agents honor a live clock and resume suspended neural searches", t => {
  const native = new NativeEngine(), web = new WebEngine();
  const query = bindings(t, native, web);
  const config = { game: "othello", dimensions: { width: 6, height: 8 } };
  const { root, evaluators } = query({ op: "init", config }).Ok;
  assert.deepEqual(evaluators.map((e: { id: string }) => e.id), ["position-mobility", "mobility", "corners", "neural"]);
  assert.equal(evaluators[3].encoder, "othello-v2");
  const { spec } = testCheckpoint();
  const select = (id: string, checkpoint?: object) => query({ op: "evaluator", id, checkpoint });
  assert.ok(select("material").Err);
  assert.ok(select("mobility", spec).Err);
  assert.ok(select("neural").Err);
  assert.ok(select("neural", { ...spec, encoder: "other" }).Err);
  assert.equal(select("neural", spec).Ok, null);
  const prediction = { sites: Array(48).fill(0), extras: [0], pairwiseAhead: [0.625, 0, 0.375] };
  for (const timeMs of [0, undefined]) {
    const actors = new Set<number>();
    let result = query({ op: "analyze", operation: "review", position: root.handle, seed: 23, visits: 48, reset: true, timeMs }).Ok;
    while ("ticket" in result) {
      assert.equal(result.input.nodes.length, 48 * 16);
      actors.add(result.input.context[0]);
      result = query({ op: "resume", ticket: result.ticket, prediction }).Ok;
    }
    assert.equal(result.evaluation.visits, timeMs === 0 ? 1 : 48);
    if (timeMs === undefined) assert.deepEqual(actors, new Set([0, 1]));
    assert.deepEqual(result.evaluation.values, [0.25, -0.25]);
  }
});

test("all games return the same definition, status and tagged board view on both hosts", t => {
  const query = bindings(t, new NativeEngine(), new WebEngine());
  for (const config of [
    { game: "chess", seed: 13 }, { game: "checkers", variant: "international" },
    { game: "checkers", dimensions: { width: 2, height: 3 }, setup: [1, 0, 0, 0, -1, 0], side: -1 },
    { game: "amazons", seed: 91 }, { game: "hex" }, { game: "dots" }, { game: "othello" },
    { game: "gomoku", variant: "swap2" }, { game: "quantum-go", groupSizes: [95, 2, 2] },
    { game: "go", rules: standardGo(5) },
  ] as const) {
    const { id, resolved, root, board, metadata } = query({ op: "init", config }, config.game).Ok;
    assert.equal(id, config.game);
    assert.equal(resolved.game, config.game);
    const view = query({ op: "view", position: root.handle }, config.game).Ok;
    assert.equal(view.game, id);
    assert.equal(view.pieces.length, board.vertices.length);
    assert.equal("metadata" in view, false);
    if (id === "chess") assert.equal(metadata.pieceSymbols.knight, "N");
    else if (id === "go") assert.equal(metadata.standard.Ok.grid.Ok.width, 5);
    else assert.equal(metadata, null);
    const session = new MatchSession(config, config.game);
    assert.deepEqual(session.header().config, resolved);
    assert.deepEqual(session.game.status(0), root.status);
    assert.deepEqual(query({ op: "init", config: resolved }).Ok.resolved, resolved);
    if (config.game === "go") assert.deepEqual(resolved.rules.cleg, config.rules!.cleg);
    if (config.game === "quantum-go") assert.deepEqual(resolved.groupSizes, [2, 95]);
    if ("setup" in config) assert.deepEqual(resolved.setup, config.setup);
  }
});

test("worker replay uses returned handles and rolls a failed suffix back to its shared prefix", () => {
  const ids = ["18446744073709551614", 70, 16, 43, 23];
  const calls: unknown[] = [];
  const line = lineClient({ game: "othello" }, {
    request(input) {
      const { op, position, checkpoint, event } = JSON.parse(input);
      if (op === "rollback") {
        calls.push(checkpoint);
        return JSON.stringify({ Ok: null });
      }
      if (op === "apply") {
        calls.push([position, event.actor]);
        if (event.actor === 9) return JSON.stringify({ Err: "Invalid actor" });
      }
      const handle = ids.shift();
      const point = { handle, checkpoint: 100 + ids.length, ply: 0, resigned: [], status: { kind: "decision", actor: 0 } };
      return JSON.stringify({ Ok: op === "init" ? { root: point } : { position: point, event, label: "move" } });
    },
  });
  const resign = (actor: number) => ({ kind: "resign", actor } as const);
  const a = resign(0), b = resign(1), c = resign(2);
  assert.equal(line.replay([a, b]).handle, 16);
  assert.equal(line.replay([a, c]).handle, 43);
  assert.throws(() => line.replay([a, b, resign(9)]), /Invalid actor/);
  assert.equal(line.replay([a]).handle, 70);
  assert.equal(line.replay([]).handle, "18446744073709551614");
  assert.deepEqual(calls, [["18446744073709551614", 0], [70, 1], 103, [70, 2], 103, [70, 1], [23, 9], 103, 104]);
});

test("random decisions for every game replay as ordinary moves, including collapses and forced turns", () => {
  for (const config of [
    { game: "chess" }, { game: "checkers", variant: "international" }, { game: "amazons" },
    { game: "hex" }, { game: "dots" }, { game: "othello" }, { game: "gomoku", variant: "swap2" },
    { game: "quantum-go", board: compileClegBoard("triB(4);"), resolution: "random" },
    { game: "quantum-go", board: compileClegBoard("torusB(3, 3);"), resolution: "owner" },
    { game: "go", rules: { ...standardGo(5), globalLimits: [1, 1],
      turns: [{ player: 0, stones: [1, 2] }, { player: 1, stones: [1, 2] }] } },
  ] as const) {
    const session = new MatchSession(config, config.game);
    const run = new RandomSelfPlay(session, session.head);
    for (let i = 0; i < 8; i++) {
      const turn = run.advance(0);
      assert.equal(run.node, session.head);
      assert.equal(session.revision, i + 1);
      if (turn === "done") break;
    }
    const snapshot = session.snapshot();
    const restored = MatchSession.restore(snapshot);
    const position = restored.game.view(restored.head);
    assert.equal(position.game, config.game);
    assert.deepEqual(position, session.game.view(session.head), config.game);
    if (config.game === "go") {
      // Spend both stone allowances before passing twice.
      assert.equal(session.revision, 4);
      assert.equal(session.game.view(session.head).result?.kind, "passes");
      assert.equal(run.advance(), "done");
      assert.deepEqual(session.snapshot(), snapshot);
    }
  }
});

test("review self-play reuses the live continuation without taking over the match", () => {
  // On a one-point Go board both players can only pass.
  const session = new MatchSession({ game: "go", rules: standardGo(1) }, "Passes", undefined,
    { initialMs: 60_000, incrementMs: 1000 });
  session.startClock();
  const head = session.submit(0, [session.game.actions(0).finish]).node;
  const clock = session.clock;
  const run = new RandomSelfPlay(session, 0, seat => seat === 0);
  assert.equal(run.advance(), "ai");
  assert.equal(run.node, head);
  assert.equal(run.advance(), "ai");
  assert.equal(run.acceptAI(session.game.randomMove(head)!), "done");
  assert.equal(session.game.view(run.node).result?.kind, "passes");
  assert.equal(session.head, head);
  assert.equal(session.revision, 1);
  assert.equal(session.clock, clock);
  assert.throws(() => new RandomSelfPlay(session, run.node), /playable position/);
});

test("a rejected replay rolls back the position store and the tree together", () => {
  const rules = othelloRules();
  const tree = new GameTree(rules);
  const head = tree.branch(0, [19, 64]);
  const reordered = { fields: { at: { id: 19, kind: "vertex" } } } as const;
  assert.ok(tree.synchronize({ nodes: [{ parent: 0, event: { kind: "move", actor: 0, move: reordered } }] }));
  const before = rules.checkpoint();
  const event = tree.record().nodes[0].event;
  assert.ok(Object.isFrozen(event) && Object.isFrozen(tree.status(head)));
  assert.ok(event.kind === "move" && Object.isFrozen(event.move.fields));
  assert.throws(() => Object.assign(event, { actor: 1 }), TypeError);
  assert.throws(() => tree.synchronizeAfter(head, [{ parent: 0, event }, { parent: head, event }]));
  assert.equal(rules.checkpoint(), before);
  assert.equal(tree.size, 2);
  assert.deepEqual(tree.view(tree.branch(0, [26, 64])).scores, [4, 1]);
});
