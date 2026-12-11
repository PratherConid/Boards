import assert from "node:assert/strict";
import test from "node:test";
import { rectangularBoard } from "../src/core/board.js";
import { compileClegBoard } from "../src/core/cleg/index.js";
import { openGame, type GameConfig } from "../src/games/catalog.js";
import { standardGo } from "../src/games/go/config.js";
import { BoardCamera, project } from "../src/web/board/camera.js";
import { cross, faceTriangles, sub, type Vec3 } from "../src/web/board/geometry.js";
import { boardPresenter } from "../src/web/games/board-presenters.js";

test("the camera starts and resets directly overhead with the board axes aligned to the screen", () => {
  const camera = new BoardCamera();
  camera.fit([1, 1, .5], .25, 1);
  const overhead = camera.matrix(1);
  const [x, y] = project([-1, -1, 0], overhead, 320, 320)!;
  const [rightX, rightY] = project([1, -1, 0], overhead, 320, 320)!;
  const [upX, upY] = project([-1, 1, 0], overhead, 320, 320)!;
  assert.ok(rightX > x && rightY === y && upX === x && upY < y);
  assert.deepEqual(project([0, 0, .5], overhead, 320, 320), [160, 160]);
  for (const dy of [-30, 30]) {
    camera.orbit(0, dy);
    assert.notDeepEqual(camera.matrix(1), overhead);
    camera.reset();
    assert.deepEqual(camera.matrix(1), overhead);
  }
});

test("orbiting combines diagonal motion and follows the camera's current axes", () => {
  const camera = new BoardCamera();
  const viewDirection = () => {
    const matrix = camera.matrix(1);
    return [3, 7, 11].map(index => Math.round(-matrix[index] * 1e6) || 0);
  };
  camera.orbit(300 / Math.SQRT2, 300 / Math.SQRT2);
  assert.deepEqual(viewDirection(), [-707107, 707107, 0]);

  camera.reset();
  camera.orbit(300, 0);
  assert.deepEqual(viewDirection(), [-1e6, 0, 0]);
  camera.orbit(0, 300);
  assert.deepEqual(viewDirection(), [0, 1e6, 0]);
});

test("all game boards provide selectable WebGL geometry at the fitted camera pose", () => {
  const games: GameConfig[] = [
    { game: "chess" }, { game: "chess", variant: "hexagonal" }, { game: "checkers" }, { game: "othello" },
    { game: "amazons" }, { game: "hex" }, { game: "dots" }, { game: "gomoku" }, { game: "quantum-go" },
    { game: "go", rules: standardGo() }, { game: "go", rules: standardGo(3, compileClegBoard("hcubB(4, [3, 3, 3, 2]);")) },
  ];
  for (const config of games) {
    const game = openGame(config);
    const board = boardPresenter(game.info.id).prepare(game.info);
    const { layout } = board;
    const state = board.frame({ position: game.view(0), enabled: [], selected: [] }, 0);
    const instances = [...board.base, ...state.instances];
    const vertices = new Set(instances.filter(instance => !instance.overlay).map(instance => instance.vertex));
    const camera = new BoardCamera();
    camera.fit(layout.bounds, layout.spacing, .8);
    const matrix = camera.matrix(.8);
    for (const [id, at] of state.anchors.entries()) {
      assert.ok(vertices.has(id), `${game.info.title} vertex ${id} has pick geometry`);
      const screen = project(at, matrix, 320, 400);
      assert.ok(screen && screen[0] > 0 && screen[0] < 320 && screen[1] > 0 && screen[1] < 400);
    }
  }
});

test("Go uses the same geometry and picking targets across embeddings", () => {
  const grid = rectangularBoard(9, 9);
  const marked = 40;
  const setup = grid.vertices.map((_, id) => id === marked ? 1 : 0);
  const scene = (embed: (position: readonly number[], id: number) => readonly number[]) => {
    const board = { ...grid, vertices: grid.vertices.map((vertex, id) => ({ ...vertex, position: embed(vertex.position, id) })) };
    const game = openGame({ game: "go", rules: { ...standardGo(9, board), setup } });
    const prepared = boardPresenter(game.info.id).prepare(game.info);
    const { layout, base } = prepared;
    const view = { position: game.view(0), enabled: [], selected: [marked] };
    const state = prepared.frame(view, 0);
    const visible = [...base, ...state.instances].filter(instance => instance.vertex !== undefined && !instance.onlyPick);
    const targets = state.instances.filter(instance => instance.onlyPick);
    assert.equal(visible.length, layout.points.length);
    assert.equal(targets.length, layout.points.length - 1);
    for (const [id, marker] of visible.entries()) {
      assert.equal(marker.vertex, id);
      assert.equal(marker.mesh, "sphere");
      assert.deepEqual(marker.at, layout.points[id]);
      if (id !== marked) assert.ok(marker.axes[0][0] < visible[marked].axes[0][0] / 3);
    }
    for (const target of targets) {
      const id = target.vertex!;
      assert.notEqual(id, marked);
      assert.deepEqual(target.at, visible[id].at);
      assert.ok(target.axes[0][0] > visible[id].axes[0][0]);
    }
    assert.deepEqual(prepared.frame({ ...view, enabled: [0] }, 0), state);
    assert.deepEqual(state.instances.find(instance => instance.mesh === "ring")?.at, layout.points[marked]);
    return { base, ...state };
  };
  const gridScene = scene(position => position);
  assert.deepEqual(scene(position => [...position, 0]), gridScene);
  const raised = scene((position, id) => [...position, id === marked ? .5 : 0]);
  assert.ok(raised.anchors[marked][2] > raised.anchors[marked - 1][2]);
});

test("a graph projection remaps higher dimensions for drawing and picking", () => {
  const game = openGame({ game: "go", rules: standardGo(2, compileClegBoard("hcubB(4, [2, 2, 2, 2]);")) });
  const present = boardPresenter(game.info.id).prepare;
  const standard = present(game.info);
  const projected = present(game.info, [[1, 0, 0, 0], [0, 1, 0, 1], [0, 0, 1, 0]]);
  assert.throws(() => present(game.info, [[1, 0, 0, 1], [0], [0, 0, 1, 0]]), /projection row needs 4 finite coefficients/);
  assert.throws(() => present(game.info, [[1, 0, 0, 1], [0, 1, 0, 0], [0, 0, Infinity, 0]]), /projection row needs 4 finite coefficients/);
  const [first, ninth] = [0, 8]; // These vertices differ only in the fourth dimension.
  assert.ok(standard.layout.points[first][0] < standard.layout.points[ninth][0]);
  assert.equal(projected.layout.points[first][0], projected.layout.points[ninth][0]);
  assert.ok(projected.layout.points[first][1] < projected.layout.points[ninth][1]);
  const frame = projected.frame({ position: game.view(0), enabled: [], selected: [] }, 0);
  assert.deepEqual(frame.anchors, projected.layout.points);
  assert.deepEqual(frame.instances.find(instance => instance.vertex === ninth && instance.onlyPick)?.at, frame.anchors[ninth]);
});

test("Othello presenters animate disc flips independently for each board surface", () => {
  const game = openGame({ game: "othello" });
  const present = boardPresenter(game.info.id).prepare;
  const board = present(game.info), preview = present(game.info);
  const from = game.view(0), move = game.actions(0).vertices[0];
  const to = game.view(game.branch(0, [move, game.actions(0, [move]).finish]));
  const flipped = from.pieces.findIndex((piece, id) => piece && piece.color !== to.pieces[id]?.color);
  assert.ok(flipped >= 0);
  const view = { position: to, enabled: [], selected: [] };
  board.positionChanged?.(from, to, 0);
  const during = board.frame(view, 90);
  const stable = preview.frame(view, 90);
  assert.equal(during.animating, true);
  assert.equal(stable.animating, false);
  assert.notDeepEqual(during.anchors[flipped], stable.anchors[flipped]);
  assert.deepEqual(board.frame(view, 180), stable);
});

test("concave graph faces render without covering the cutout", () => {
  const face: Vec3[] = [[0, 0, 0], [3, 0, 0], [3, 3, 0], [2, 3, 0], [2, 1, 0], [1, 1, 0], [1, 3, 0], [0, 3, 0]];
  const triangles = faceTriangles(face);
  assert.equal(triangles.length, face.length - 2);
  const area = triangles.reduce((sum, [a, b, c]) => sum + Math.abs(cross(sub(b, a), sub(c, a))[2]) / 2, 0);
  assert.equal(area, 7);
});
