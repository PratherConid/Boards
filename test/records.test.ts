import assert from "node:assert/strict";
import test from "node:test";
import { readMatchFile, writeMatchFile } from "../src/match/files.js";

test("played Go placements match both SGF and Goes records", () => {
  const played = readMatchFile("start.sgf", "(;SZ[3])");
  played.submit(0, [0, played.game.actions(0).finish]);
  const sgf = readMatchFile("game.sgf", "(;SZ[3];B[ac])");
  const goes = readMatchFile("game.json", JSON.stringify({
    config: {
      boardDescr: "rectB(3,3);", numPlayers: 2, numStones: 2,
      turnList: [{ player: 1, stones: [1, 0] }, { player: 2, stones: [0, 1] }],
    },
    moves: [{ pos: 0, stone: 1 }],
  }));
  assert.deepEqual(sgf.game.record(), played.game.record());
  assert.deepEqual(goes.game.record(), played.game.record());
});

test("shared Goes scoring survives Boards JSON and cannot be mislabeled as SGF", () => {
  const imported = readMatchFile("shared.json", JSON.stringify({
    config: {
      boardDescr: "rectB(3,3);", numPlayers: 2, numStones: 2,
      turnList: [{ player: 1, stones: [1, 0] }, { player: 2, stones: [0, 1] }],
      stoneToPlayerMap: { 1: [1, 2], 2: [] }, scoreRule: "territory", koRule: "simple",
    },
    moves: [],
  }));
  assert.ok(imported.config.game === "go");
  assert.deepEqual(imported.config.rules.scoring, [
    { territory: [1, 1], stones: [0, 0], captures: [[1, 0], [0, 1]] },
    { territory: [0, 0], stones: [0, 0], captures: [[1, 0], [0, 1]] },
  ]);
  assert.deepEqual(readMatchFile("go.json", writeMatchFile("go.json", imported)).config, imported.config);
  assert.throws(() => writeMatchFile("go.sgf", imported), /compatible rule profile/);
});

test("recorded outcomes export independently of their display labels", () => {
  for (const [name, source, expected] of [
    ["score.sgf", "(;SZ[9]RE[B+2.5])", /RE\[B\+2\.5\]/],
    ["clock.pgn", '[Termination "time forfeit"]\n1. e4 1-0', /Termination "time forfeit"/],
  ] as const) {
    const original = writeMatchFile("match.json", readMatchFile(name, source));
    const renamed = original.replace(/Recorded (win by 2\.5 points|time forfeit)/, "Final result");
    assert.notEqual(renamed, original);
    const restored = readMatchFile("match.json", renamed);
    assert.match(writeMatchFile(name, restored), expected);
    assert.throws(() => readMatchFile("match.json", renamed.replace(/"kind":\s*"(score|timeout)"/, '"kind":"invalid"')), /Invalid recorded/);
  }
});

test("a tied Go game round-trips as a draw and Cleg programs are read-only", () => {
  const tied = readMatchFile("draw.sgf", "(;SZ[9]KM[0];B[];W[])");
  const sgf = writeMatchFile("draw.sgf", tied);
  assert.match(sgf, /RE\[0\]/);
  const replay = readMatchFile("draw.sgf", sgf);
  assert.deepEqual(replay.game.view(replay.head).result?.winners, []);
  assert.throws(() => writeMatchFile("board.cleg", tied), /import-only.*\.json/);
});

test("PGN imports nested variations, canonical Chess notation, and a recorded result", () => {
  const source = `[Event "A study"]
[Result "1-0"]

1.e4 (1. d4 d5 (1... Nf6 {An alternative} $1)) e5 2.Nf3 Nc6 3.Bb5 a6 1-0`;
  const imported = readMatchFile("opening.pgn", source);
  const { game, head, title } = imported;
  assert.equal(title, "A study");
  assert.deepEqual(game.describe(0).children.map(id => game.describe(id).label), ["e4", "d4"]);
  const [, queensPawn] = game.describe(0).children;
  assert.deepEqual(game.describe(queensPawn).children.map(id => game.describe(id).label), ["d5", "Nf6"]);
  assert.equal(game.view(head).ply, 6);
  assert.deepEqual(game.view(head).result, { kind: "recorded", winners: [0], reason: "Recorded win" });
  assert.equal(game.actions(head).finishKind, null);
  assert.throws(() => game.branch(head, [12, 28, game.actions(head).finish]), /has ended/);
  const replay = readMatchFile("exported.pgn", writeMatchFile("exported.pgn", imported));
  assert.deepEqual(replay.game.history(), game.history());
  assert.deepEqual(replay.game.view(replay.head), game.view(head));

  const fen = '[FEN "7k/8/8/8/8/8/8/1N3N1K w - - 0 1"]';
  const disambiguated = readMatchFile("study.pgn", `${fen}\n1.Nbd2 *`);
  assert.equal(disambiguated.game.describe(1).label, "Nbd2");
  assert.throws(() => readMatchFile("study.pgn", `${fen}\n1.Nd2 *`), /No unique legal Chess move/);
  const randomized = readMatchFile("random.pgn", '[Variant "Chess960"]\n[FEN "4k3/8/8/8/8/8/8/6KR w H - 0 3"]\n3. 0-0 *');
  assert.match(writeMatchFile("random.pgn", randomized), /3\. O-O \*/);
});

test("Boards JSON and PGN preserve custom Chess draw limits and the FEN counter", () => {
  const source = '[BoardsDrawLimits "1 2"]\n[FEN "4k3/8/8/8/8/8/r6P/R3K3 b - - 3 8"]\n8... Ra3 1/2-1/2';
  const saved = readMatchFile("draw.pgn", source);
  for (const name of ["game.pgn", "game.json"]) {
    const replay = readMatchFile(name, writeMatchFile(name, saved));
    assert.equal(replay.game.view(replay.head).result?.kind, "move-limit");
    assert.equal(replay.game.actions(0).options[0]?.id, "claim-draw");
    const capture = replay.game.branch(0, replay.game.readNotation(0, "Rxa1+"));
    assert.equal(replay.game.view(capture).result, null);
    assert.equal(replay.game.actions(capture).options.length, 0);
  }
});

test("SGF rule names match whole aliases and round-trip through one canonical profile", () => {
  for (const [input, name, score, ko, suicide] of [
    [undefined, "Boards situational superko", "area", "situational", false],
    ["AGA", "Boards situational superko", "area", "situational", false],
    ["  BOARDS   Simple ko ", "Boards simple ko", "area", "simple", false],
    ["Korean", "Japanese", "territory", "simple", false],
    ["chinese", "Chinese", "area", "positional", false],
    ["NZ", "New Zealand", "area", "situational", true],
    ["Tromp Taylor", "Tromp-Taylor", "area", "positional", true],
  ] as const) {
    const session = readMatchFile("game.sgf", `(;SZ[3]${input === undefined ? "" : `RU[${input}]`})`);
    const { config } = session;
    assert.ok(config.game === "go");
    const { scoring, koRule, allowSuicide } = config.rules;
    assert.deepEqual([koRule, allowSuicide], [ko, suicide]);
    assert.deepEqual(scoring[0], score === "area"
      ? { territory: [1, 0], stones: [1, 0], captures: [[0, 0], [0, 0]] }
      : { territory: [1, 0], stones: [0, 0], captures: [[0, 1], [0, 1]] });
    const exported = writeMatchFile("game.sgf", session);
    assert.ok(exported.includes(`RU[${name}]`));
    assert.deepEqual(readMatchFile("game.sgf", exported).config, config);
  }
  for (const value of ["", "Not Japanese", "Chinese + Korean", "TrompXTaylor"]) {
    assert.throws(() => readMatchFile("game.sgf", `(;RU[${value}])`), { message: `Unrecognized SGF rules (RU) "${value}".` });
  }
  assert.throws(() => readMatchFile("game.sgf", "(;SZ[3];B[aa](;W[ab])(;RU[Japanese]W[ba]))"), /RU.*Japanese.*root/);
});

test("SGF imports rectangular setup, both pass conventions, a variation, and the original result", () => {
  const source = String.raw`(;GM[1]FF[4]SZ[5:4]KM[-2.5]PL[W]AB[aa:ba]C[comment with \] bracket]RE[W+0.5]
    ;W[cc](;B[dd];W[];B[tt])(;B[ea]))`;
  const match = readMatchFile("go-study.sgf", source);
  const decoded = readMatchFile("study.json", writeMatchFile("study.json", match));
  const saved = decoded.snapshot();
  assert.throws(() => readMatchFile("study.json", JSON.stringify({ ...saved, rulesVersion: undefined })), /unsupported rules version/);
  assert.throws(() => readMatchFile("study.json", JSON.stringify({ ...saved, actionVersion: undefined })), /unsupported action version/);
  assert.throws(() => readMatchFile("study.json", JSON.stringify({ ...saved, revision: undefined })), /Invalid saved match revision/);
  const { game, head } = decoded;
  assert.equal(game.info.board.vertices.length, 20);
  assert.equal(game.view(0).actor, 1);
  assert.deepEqual(game.view(0).pieces.flatMap((piece, id) => piece ? [id] : []), [15, 16]);
  assert.deepEqual(game.describe(1).children.map(id => game.describe(id).label), ["Color 1 · D1", "Color 1 · E4"]);
  assert.deepEqual(game.history().map(node => node.label).slice(3, 5), ["Pass", "Pass"]);
  assert.equal(game.view(head).ply, 4);
  assert.deepEqual(game.view(head).result, { kind: "score", margin: 0.5, winners: [1], reason: "Recorded win by 0.5 points" });
  assert.throws(() => readMatchFile("wrong.sgf", "(;SZ[5];W[aa])"), /Unexpected SGF turn/);
  const replay = readMatchFile("exported.sgf", writeMatchFile("exported.sgf", decoded));
  assert.deepEqual(replay.game.history(), game.history());
  assert.deepEqual(replay.game.view(replay.head), game.view(head));
});
