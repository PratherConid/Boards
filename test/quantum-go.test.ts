import assert from "node:assert/strict";
import test from "node:test";
import { compileClegBoard } from "../src/core/cleg/index.js";
import { GameTree } from "../src/core/game-tree.js";
import { completeSelection } from "../src/core/move.js";
import { quantumRules } from "../src/games/quantum-go/rules.js";
import { MatchSession } from "../src/match/session.js";

const small = compileClegBoard("rectB(3, 3);");
const medium = compileClegBoard("rectB(5, 5);");

test("human input distinguishes passing, optional Finish and the last selection", () => {
  const game = new GameTree(quantumRules({ board: small, groupSizes: [2, 3] }));
  const start = game.actions(0);
  assert.equal(start.finishKind, "pass");
  assert.deepEqual(completeSelection([], start, "pass"), [start.finish]);
  assert.deepEqual(completeSelection([], start, "finish"), [start.finish]);
  assert.throws(() => completeSelection([0], game.actions(0, [0]), "finish"), /Complete the move/);
  const pair = game.actions(0, [0, 1]);
  assert.equal(completeSelection([0, 1], pair, "play"), undefined);
  assert.throws(() => completeSelection([0, 1], pair, "pass"), /Passing is unavailable/);
  assert.deepEqual(completeSelection([0, 1], pair, "finish"), [0, 1, start.finish]);
  const three = [0, 1, 2];
  assert.deepEqual(completeSelection(three, game.actions(0, three), "play"), [...three, start.finish]);
  assert.throws(() => game.validate(0, three), /must end with Finish/);
});

test("allowed sizes control completion, continuations and self-play as the board fills", () => {
  for (const groupSizes of [[], [0, 1], [-1], [1.5]]) {
    assert.throws(() => quantumRules({ groupSizes }), /positive integer/);
  }
  const rules = quantumRules({ board: small, groupSizes: [12, 6, 6, 4], touchAutocollapse: false });
  assert.deepEqual(rules.resolved.groupSizes, [4, 6, 12]);
  const tree = new GameTree(rules);
  const sites = [0, 1, 2, 3, 4, 5];
  for (let n = 1; n <= sites.length; n++) {
    const draft = tree.actions(0, sites.slice(0, n));
    assert.equal(draft.finishKind, n === 4 || n === 6 ? "move" : null);
    assert.equal(draft.vertices.length, n < 6 ? 9 - n : 0);
  }
  assert.throws(() => tree.branch(0, [0, 1, 2, 2, 9]));
  const head = tree.branch(0, [...sites, 9]);
  assert.deepEqual(tree.actions(head).vertices, []);
  assert.deepEqual(tree.randomMove(head), { fields: {} });
});

test("self-play samples groups even when the number of combinations exceeds floating-point range", () => {
  const board = compileClegBoard("rectB(40, 30);");
  const rules = quantumRules({ board, groupSizes: [600] });
  const move = rules.randomMove(rules.initial, 42);
  const sites = move?.fields.sites;
  assert.ok(sites?.kind === "vertices");
  assert.equal(new Set(sites.ids).size, 600);
});

test("a single stone triggers contact across layers of a saved Cleg board in either order", () => {
  const board = compileClegBoard("cublatB(2, 2, 2);");
  for (const resolutionOrder of ["opponents-first", "mover-first"] as const) {
    const session = new MatchSession({ game: "quantum-go", board, resolutionOrder }, "Single");
    assert.equal(session.game.actions(0, [0]).finishKind, "move");
    session.submit(0, [0, 3, 7, 8]);
    session.submit(1, [4, 8]); // Directly above site 0.
    const { game, head, config } = MatchSession.restore(session.snapshot());
    assert.ok(config.game === "quantum-go");
    assert.deepEqual(config.board, board);
    assert.deepEqual(game.actions(head).vertices, [0, 3, 7]);
    assert.equal(game.view(head).pieces[4]?.kind, "stone");
    const settled = game.branch(head, [0, 8]);
    assert.equal(game.view(settled).pieces[4]?.kind, "stone");
    assert.equal(game.view(settled).highlighted, undefined);
    assert.equal(game.view(settled).ply, 2);
  }
});

test("touch autocollapse ends the first selection and rejects later contact in either order", () => {
  const tree = new GameTree(quantumRules({ board: small, groupSizes: [2] }));
  const first = tree.branch(0, [0, 8, 9]);
  const touching = tree.actions(first, [1]);
  assert.equal(touching.finishKind, "move");
  assert.deepEqual(touching.vertices, []);
  assert.deepEqual(tree.actions(first, [4]).vertices, [2, 6]);
  assert.throws(() => tree.branch(first, [4, 1, 9]));
  assert.throws(() => tree.branch(first, [1, 4, 9]));
  const pending = tree.branch(first, [1, 9]);
  assert.equal(tree.view(pending).pieces[1]?.kind, "stone");
  assert.deepEqual(tree.actions(pending).vertices, [0, 8]);
  const settled = tree.branch(pending, [0, 9]);
  assert.equal(tree.view(settled).highlighted, undefined);
  const replay = new GameTree(quantumRules({ board: small, groupSizes: [2] }), tree.record());
  assert.deepEqual(replay.view(settled), tree.view(settled));
});

test("autocollapse respects same-color contact and keeps forced single stones available in self-play", () => {
  for (const resolveSameColor of [true, false]) {
    const tree = new GameTree(quantumRules({ board: small, groupSizes: [4], resolveSameColor }));
    const black = tree.branch(0, [0, 2, 6, 8, 9]);
    const again = tree.branch(black, [9]);
    const draft = tree.actions(again, [1]);
    assert.equal(draft.finishKind, resolveSameColor ? "move" : null);
    assert.equal(draft.vertices.length, resolveSameColor ? 0 : 4);
    if (resolveSameColor) {
      // Only the center avoids contact. It cannot complete a group of four.
      assert.deepEqual(tree.actions(again).vertices, [1, 3, 5, 7]);
      const pending = tree.branch(again, tree.randomMove(again)!);
      assert.deepEqual(tree.actions(pending).vertices, [0, 2, 6, 8]);
    }
  }
});

test("indirect captures remove entangled sites and leave a lone survivor fixed", () => {
  const tree = new GameTree(quantumRules({ board: small, resolveSameColor: false }));
  // Black connects 0 to 1 and 3. White captures the string without touching 0 or 8.
  const moves = [[0, 8], [], [1], [2], [3], [4], [], [6]];
  const head = moves.reduce((node, sites) => tree.branch(node, [...sites, 9]), 0);
  const view = tree.view(head);
  assert.equal(view.game, "quantum-go");
  assert.deepEqual(view.details.captures, [[0, 3], [0, 0]]);
  assert.equal(view.pieces[0], null);
  assert.equal(view.pieces[8]?.kind, "stone");
  assert.ok(tree.actions(head).vertices.includes(0));
});

test("same-color contact counts between placements and is rechecked after each choice", () => {
  for (const resolutionOrder of ["opponents-first", "mover-first"] as const) {
    const tree = new GameTree(quantumRules({ board: medium, resolutionOrder, touchAutocollapse: false }));
    const black = tree.branch(0, [0, 1, 25]); // Neighbors in a single placement stay entangled.
    assert.equal(tree.actor(black), 1);
    const white = tree.branch(black, [4, 24, 25]);
    const contact = tree.branch(white, [2, 3, 25]); // Black touches both colors.
    if (resolutionOrder === "opponents-first") {
      assert.deepEqual(tree.actions(contact).vertices, [4, 24]);
      const older = tree.branch(contact, [24, 25]);
      assert.deepEqual(tree.actions(older).vertices, [0, 1]);
      const away = tree.branch(older, [0, 25]);
      assert.equal(tree.view(away).pieces[2]?.kind, "quantum");
      assert.equal(tree.actor(away), 1);
      assert.deepEqual(tree.actions(tree.branch(older, [1, 25])).vertices, [2, 3]);
    } else {
      assert.deepEqual(tree.actions(contact).vertices, [2, 3]);
      const same = tree.branch(contact, [2, 25]);
      assert.deepEqual(tree.actions(same).vertices, [0, 1]);
      const away = tree.branch(same, [0, 25]);
      assert.equal(tree.view(away).pieces[4]?.kind, "quantum");
      assert.equal(tree.view(away).highlighted, undefined);
      assert.deepEqual(tree.actions(tree.branch(contact, [3, 25])).vertices, [4, 24]);
    }
  }
});

test("a fixed stone triggers same-color resolution only when enabled, in either placement order", () => {
  for (const resolveSameColor of [true, false]) {
    for (const singleFirst of [true, false]) {
      const draws: number[] = [];
      const tree = new GameTree(quantumRules({ board: small, resolveSameColor, resolution: "random", touchAutocollapse: false }),
        undefined, size => { draws.push(size); return 0; });
      const pair = [0, 8, 9], single = [1, 9];
      const first = tree.branch(0, singleFirst ? single : pair);
      const head = tree.branch(tree.branch(first, [9]), singleFirst ? pair : single);
      assert.deepEqual(draws, resolveSameColor ? [2] : []);
      assert.equal(tree.view(head).pieces[1]?.kind, "stone");
      assert.equal(tree.view(head).pieces[0]?.kind, resolveSameColor ? "stone" : "quantum");
    }
  }
});

test("opponents-only contact resolves independent groups in cyclic seat order", () => {
  const session = new MatchSession({
    game: "quantum-go", board: medium, players: 3, resolveSameColor: false, touchAutocollapse: false,
  }, "Contact");
  const play = (...sites: number[]) => session.submit(session.revision, [...sites, session.game.actions(session.head).finish]);
  play(0, 20); // Black
  play(4, 24); // White
  play(10, 14); // Red
  play(1, 21); // Black, adjacent to the first pair
  const stable = session.game.view(session.head);
  assert.notEqual(stable.pieces[0]?.label, stable.pieces[1]?.label);
  assert.throws(() => play(0, 2));
  play(5, 6, 9); // White touches Red and both Black pairs
  const pending = session.snapshot();
  for (const [actor, sites] of [[2, [10, 14]], [0, [0, 20]], [0, [1, 21]], [1, [5, 6, 9]]] as const) {
    assert.equal(session.game.actor(session.head), actor);
    assert.deepEqual(session.game.actions(session.head).vertices, sites);
    assert.equal(session.game.actions(session.head).finishKind, null);
    play(sites[0]);
  }
  assert.equal(session.game.actor(session.head), 2);
  assert.equal(session.game.view(session.head).ply, 5);
  const restored = MatchSession.restore(pending);
  assert.deepEqual(restored.game.actions(restored.head).vertices, [10, 14]);
  assert.deepEqual(MatchSession.restore(session.snapshot()).game.view(session.head), session.game.view(session.head));
});

test("placing player first skips opponents separated by the chosen stone, including after replay", () => {
  const session = new MatchSession({
    game: "quantum-go", board: medium, players: 3, resolutionOrder: "mover-first", touchAutocollapse: false,
  }, "Mover first");
  session.submit(0, [0, 20, 25]); // Black
  session.submit(1, [4, 24, 25]); // White
  session.submit(2, [1, 3, 12, 25]); // Red touches Black at 1 and White at 3.
  const { game, head } = MatchSession.restore(session.snapshot());
  assert.equal(game.actor(head), 2);
  assert.deepEqual(game.actions(head).vertices, [1, 3, 12]);
  const away = game.branch(head, [12, 25]);
  assert.equal(game.actor(away), 0);
  assert.equal(game.view(away).highlighted, undefined);
  assert.equal(game.view(away).pieces[12]?.kind, "stone");
  const contact = game.branch(head, [3, 25]);
  assert.equal(game.actor(contact), 1);
  assert.deepEqual(game.actions(contact).vertices, [4, 24]);
  const settled = game.branch(contact, [4, 25]);
  assert.equal(game.actor(settled), 0);
  assert.equal(game.view(settled).ply, 3);
  assert.equal(game.view(settled).pieces[0]?.kind, "quantum");
});

test("random collapse samples only groups still required, with equal weights and replayable results", () => {
  const draws = [1, 0, 2];
  const sizes: number[] = [];
  const options = { board: small, resolution: "random", touchAutocollapse: false } as const;
  const tree = new GameTree(quantumRules(options), undefined, size => {
    sizes.push(size);
    return draws.shift()!;
  });
  const first = tree.branch(0, [0, 8, 9]);
  const away = tree.branch(first, [1, 3, 6, 9]); // Black keeps 8, away from White
  const contact = tree.branch(first, [1, 3, 6, 9]); // Black keeps 0, White keeps 6
  assert.deepEqual(sizes, [2, 2, 3]);
  const placement = tree.describe(away).parent!;
  assert.deepEqual(tree.describe(first).children, [placement]);
  assert.deepEqual(tree.describe(placement).children, [away, tree.describe(contact).parent]);
  assert.equal(tree.view(away).pieces[1]?.kind, "quantum");
  assert.equal(tree.view(contact).pieces[6]?.kind, "stone");
  assert.equal(tree.view(contact).pieces[1], null);
  const restored = new GameTree(quantumRules(options), tree.record(), () => { throw new Error("Resampled"); });
  assert.deepEqual(restored.view(away), tree.view(away));
  assert.deepEqual(restored.view(contact), tree.view(contact));
});

test("capture and suicide are evaluated after resolution, including contact with ordinary stones", () => {
  const tree = new GameTree(quantumRules({ board: small, touchAutocollapse: false }));
  let head = 0;
  const play = (...sites: number[]) => tree.view(head = tree.branch(head, [...sites, 9]));
  play(0, 8);
  play(1, 3);
  // Both liberties of 0 are temporarily covered. Choosing 1 restores the other liberty.
  assert.equal(play(0).pieces[0]?.kind, "stone");
  assert.equal(play(1).pieces[0]?.kind, "stone");
  assert.deepEqual(play(4, 7).highlighted, [4, 7]);
  play(4);
  play(3, 5);
  const captured = play(3);
  assert.equal(captured.pieces[0], null);
  assert.equal(captured.game, "quantum-go");
  assert.deepEqual(captured.details.captures, [[0, 1], [0, 0]]);
});

test("failed placements pass, optionally preserving earlier resolutions, and never score captures", () => {
  for (const failedPlacement of ["restore", "keep"] as const) {
    const tree = new GameTree(quantumRules({ board: small, failedPlacement, touchAutocollapse: false }));
    let head = 0;
    const play = (...sites: number[]) => tree.view(head = tree.branch(head, [...sites, 9]));
    play(1, 2);
    play();
    const before = play(3, 6);
    play(0, 8);
    play(1);
    play(3);
    const failed = play(0); // Both neighboring groups kept the stones next to 0.
    assert.match(failed.notice!, /Suicide/);
    assert.equal(failed.game, "quantum-go");
    assert.deepEqual(failed.details.captures, [[0, 0], [0, 0]]);
    if (failedPlacement === "restore") assert.deepEqual(failed.pieces, before.pieces);
    else assert.deepEqual(failed.pieces.map(p => p?.kind ?? null),
      [null, "stone", null, "stone", null, null, null, null, null]);
    assert.equal(play().result?.kind, "passes");
  }
});

test("retry restores resolved groups and returns the turn to the placer after suicide", () => {
  for (const resolution of ["owner", "random"] as const) {
    const rules = quantumRules({ board: small, failedPlacement: "retry", resolution });
    const tree = new GameTree(rules, undefined, () => 0);
    let head = 0;
    const play = (...sites: number[]) => tree.view(head = tree.branch(head, [...sites, 9]));
    play(1, 2);
    play();
    const before = play(3, 6);
    play(0); // White touches two Black groups. Black keeps both neighbors of 0.
    if (resolution === "owner") { play(1); play(3); }
    const failed = tree.view(head);
    assert.match(failed.notice!, /Suicide.*try again/i);
    assert.deepEqual(failed, { ...before, notice: failed.notice });
    const replay = new GameTree(rules, tree.record(), () => { throw new Error("Resampled"); });
    assert.deepEqual(replay.view(head), failed);
    const next = replay.view(replay.branch(head, [8, 9]));
    assert.equal(next.pieces[8]?.color, before.actor);
    assert.equal(next.ply, before.ply + 1);
    assert.equal(next.notice, undefined);
  }
});

test("superko checks the settled board after captures and retry preserves the previous turn", () => {
  for (const failedPlacement of ["keep", "retry"] as const) {
    const tree = new GameTree(quantumRules({ board: small, failedPlacement, touchAutocollapse: false }));
    let head = 0;
    const play = (...sites: number[]) => tree.view(head = tree.branch(head, [...sites, 9]));
    play(2, 8); play(1, 7); play(2); play(1);
    play(4, 8); play(4);
    play(3, 7); play(3);
    play(0, 8);
    const capture = play(0);
    assert.equal(capture.game, "quantum-go");
    assert.deepEqual(capture.details.captures, [[0, 0], [1, 0]]);
    play(1, 7);
    const recapture = play(1);
    assert.match(recapture.notice!, /Superko/);
    assert.deepEqual(recapture.pieces, capture.pieces);
    assert.equal(recapture.game, "quantum-go");
    assert.deepEqual(recapture.details.captures, capture.details.captures);
    if (failedPlacement === "retry") {
      assert.deepEqual(recapture, { ...capture, notice: recapture.notice });
      assert.match(tree.describe(head).label, /Superko.*retry/);
      assert.match(play(1).notice!, /Superko/);
    }
  }
});

test("retry preserves an earlier pass and self-play can pass when every placement fails", () => {
  const rules = quantumRules({ board: compileClegBoard("rectB(1, 1);"), failedPlacement: "retry" });
  const tree = new GameTree(rules, undefined, () => 0);
  const failed = tree.branch(tree.branch(0, [1]), [0, 1]);
  assert.equal(tree.view(failed).result, null);
  const pass = tree.randomMove(failed);
  assert.deepEqual(pass, { fields: {} });
  assert.equal(tree.view(tree.branch(failed, pass)).result?.kind, "passes");
});

test("one full round of passes scores area with every unresolved stone still on the board", () => {
  const tree = new GameTree(quantumRules({ board: small, players: 3 }));
  let head = tree.branch(0, [0, 4, 8, 9]);
  for (let i = 0; i < 3; i++) {
    assert.equal(tree.view(head).result, null);
    head = tree.branch(head, [9]);
  }
  const final = tree.view(head);
  assert.equal(final.result?.kind, "passes");
  assert.deepEqual(final.scores, [9, 0, 0]);
  assert.equal(final.pieces.filter(p => p?.kind === "stone").length, 3);
  assert.equal(tree.size, 5);
});
