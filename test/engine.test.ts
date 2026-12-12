import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";
import { BoardBuilder as NativeBuilder, Engine as NativeEngine } from "#engine";
import { BoardBuilder as WebBuilder, Engine as WebEngine, initSync } from "#wasm";
import { clegFontNames } from "../src/core/cleg/font-names.js";
import { GameTree } from "../src/core/game-tree.js";
import { standardGo } from "../src/games/go/config.js";
import { othelloRules } from "../src/games/othello/rules.js";
import { MatchSession } from "../src/match/session.js";
import { playRandomBatch } from "../src/match/self-play.js";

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
  assert.equal(query({ op: "init", config }).Ok.board.vertices.length, 45);
  const { finish, vertices } = query({ op: "inspect", actions: [] }).Ok;
  const sampled = query({ op: "randomMove", seed: 0xffffffff }).Ok;
  assert.ok(vertices.includes(sampled.fields.at.id));
  for (const site of vertices.slice(0, 2)) {
    const { move } = query({ op: "decode", actions: [site, finish] }).Ok;
    const position = query({ op: "play", move }).Ok;
    assert.ok(query({ op: "play", position, move }).Err);
    assert.deepEqual(query({ op: "view", position }).Ok.scores, [4, 1]);
  }
  assert.deepEqual(query({ op: "view" }).Ok.scores, [2, 2]);
});

test("random decisions for every game replay as ordinary moves, including measurements and forced turns", () => {
  for (const config of [
    { game: "chess" }, { game: "checkers", variant: "international" }, { game: "amazons" },
    { game: "hex" }, { game: "dots" }, { game: "othello" }, { game: "gomoku", variant: "swap2" },
    { game: "quantum-go", size: 3, maxWorlds: 1 },
    { game: "go", rules: { ...standardGo(5), globalLimits: [1, 1],
      turns: [{ player: 0, stones: [1, 2] }, { player: 1, stones: [1, 2] }] } },
  ]) {
    const session = new MatchSession(config, config.game);
    for (let i = 0; i < 8; i++) {
      const more = playRandomBatch(session, 0);
      assert.equal(session.revision, i + 1);
      if (!more) break;
    }
    const snapshot = session.snapshot();
    const restored = MatchSession.restore(snapshot);
    assert.deepEqual(restored.game.view(restored.head), session.game.view(session.head), config.game);
    if (config.game === "quantum-go") assert.ok(snapshot.tree.nodes.some(node => node.event.kind === "chance"));
    if (config.game === "go") {
      // Spend both stone allowances before passing twice.
      assert.equal(session.revision, 4);
      assert.equal(session.game.view(session.head).result?.kind, "passes");
      assert.equal(playRandomBatch(session), false);
      assert.deepEqual(session.snapshot(), snapshot);
    }
  }
});

test("a rejected replay rolls back the position store and the tree together", () => {
  const rules = othelloRules();
  const tree = new GameTree(rules);
  const head = tree.branch(0, [19, 64]);
  const reordered = { fields: { at: { id: 19, kind: "vertex" } } } as const;
  assert.ok(tree.synchronize({ nodes: [{ parent: 0, event: { kind: "move", actor: 0, move: reordered } }] }));
  const before = rules.checkpoint();
  const event = tree.record().nodes[0].event;
  assert.throws(() => tree.synchronizeAfter(head, [{ parent: 0, event }, { parent: head, event }]));
  assert.equal(rules.checkpoint(), before);
  assert.equal(tree.size, 2);
  assert.deepEqual(tree.view(tree.branch(0, [26, 64])).scores, [4, 1]);
});
