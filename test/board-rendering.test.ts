import assert from "node:assert/strict";
import test from "node:test";
import { compileClegBoard, selectClegFaces } from "../src/core/cleg/index.js";
import { id64 } from "../src/core/id.js";
import { readPick, writePick } from "../src/web/board/picking.js";
import { GameTree } from "../src/core/game-tree.js";
import { gridBoard } from "../src/engine/graph.js";
import { openGame, type GameRequest } from "../src/games/catalog.js";
import { checkersRules } from "../src/games/checkers/rules.js";
import { pieceNames } from "../src/games/chess/pieces.js";
import { xiangqiBoard, xiangqiOpening } from "../src/games/chess/position.js";
import { chessPiece } from "../src/games/chess/web/piece-meshes.js";
import { standardGo } from "../src/games/go/config.js";
import { BoardCamera, project } from "../src/web/board/camera.js";
import { cross, faceTriangles, sub, type Vec3 } from "../src/web/board/geometry.js";
import { boardMeshes } from "../src/web/board/meshes.js";
import { boardPresenter } from "../src/web/board-presenters.js";

test("picking preserves 64-bit vertex IDs including zero across buffer reuse", () => {
  const pixel = new Uint32Array(4);
  for (const value of [0n, 1n << 24n, 1n << 32n, (1n << 53n) + 1n, (1n << 64n) - 1n]) {
    const id = id64(value);
    writePick(pixel, 0, id);
    assert.equal(readPick(pixel), id);
    assert.equal(BigInt(JSON.parse(JSON.stringify(id))), value);
  }
  writePick(pixel, 0);
  assert.equal(readPick(pixel), undefined);
  assert.throws(() => writePick(pixel, 0, 2 ** 53));
  assert.throws(() => id64(1n << 64n));
});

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
  const games: GameRequest[] = [
    { game: "chess" }, { game: "chess", variant: "hexagonal", size: 6 }, { game: "checkers" }, { game: "othello" },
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

test("the Chess surface stays the same when the opening changes", () => {
  const presenter = boardPresenter("chess");
  const surface = (config: GameRequest) => presenter.prepare(openGame(config).info).base;
  assert.deepEqual(surface(xiangqiOpening), surface(xiangqiBoard));
});

test("Chess uses image-derived prisms and matching top artwork on square and hexagonal boards", () => {
  const meshes = new Map<string, Float32Array>();
  const faces = new Set<string>();
  const games: GameRequest[] = [
    { game: "chess" },
    { game: "chess", variant: "hexagonal", size: 6 },
    xiangqiOpening,
  ];
  for (const config of games) {
    const game = openGame(config);
    const prepared = boardPresenter(game.info.id).prepare(game.info);
    const position = game.view(0);
    const frame = prepared.frame({ position, enabled: [], selected: [] }, 0);
    const bodies = frame.instances.filter(instance => !instance.overlay);
    const tops = frame.instances.filter(instance => instance.overlay);
    assert.equal(bodies.length, position.pieces.filter(Boolean).length);
    assert.equal(tops.length, bodies.length);
    for (const [index, { mesh, vertex, at, axes }] of bodies.entries()) {
      assert.ok(mesh instanceof Float32Array && typeof vertex === "number");
      const piece = position.pieces[vertex]!;
      const key = `${piece.kind}/${piece.color}`;
      assert.ok(!meshes.has(key) || meshes.get(key) === mesh);
      assert.equal(axes[2][2], .04 * prepared.layout.spacing);
      assert.ok(at[2] - axes[2][2] > prepared.layout.points[vertex][2]);
      const top = tops[index];
      assert.deepEqual(top.at.slice(0, 2), at.slice(0, 2));
      assert.ok(top.at[2] > at[2] + axes[2][2]);
      assert.equal(top.vertex, undefined);
      assert.ok(top.graphic && typeof top.graphic !== "string" && prepared.graphics?.includes(top.graphic));
      faces.add(Buffer.from(top.graphic.pixels).toString("base64"));
      meshes.set(key, mesh);
    }
  }
  assert.equal(meshes.size, pieceNames.length * 2);
  assert.equal(faces.size, meshes.size, "each piece and side has distinct artwork");
  for (const mesh of meshes.values()) {
    const normals = { top: 0, bottom: 0, wall: 0 };
    for (let i = 0; i < mesh.length; i += 8) {
      const z = mesh[i + 2], nz = mesh[i + 5];
      assert.ok(z === 1 || z === -1);
      if (nz === 1 && z === 1) normals.top++;
      else if (nz === -1 && z === -1) normals.bottom++;
      else if (nz === 0) normals.wall++;
      else assert.fail("The prism needs a flat cap at each end and vertical walls.");
    }
    assert.ok(normals.top > 0 && normals.top === normals.bottom && normals.wall > 0);
  }
});

test("Amazons uses chess queens and one unadorned cross for each blocked square", () => {
  const game = openGame({ game: "amazons" });
  const board = boardPresenter("amazons").prepare(game.info);
  const move = game.selectLabels(0, [], ["d1", "d2", "d1"]);
  const position = game.view(game.branch(0, [...move, game.actions(0).finish]));
  const { instances } = board.frame({ position, selected: [], enabled: [] }, 0);
  const bodies = instances.filter(item => !item.overlay);
  const tops = instances.filter(item => item.graphic);
  assert.equal(bodies.length, 9);
  assert.equal(instances.length, 17);
  for (const color of [0, 1]) {
    const queen = chessPiece("queen", color);
    assert.equal(bodies.filter(item => item.mesh === queen.body).length, 4);
    assert.equal(tops.filter(item => item.graphic === queen.top).length, 4);
  }
  const cross = bodies.find(item => item.vertex === move[2])!;
  assert.ok(cross.mesh instanceof Float32Array);
  assert.equal(cross.color, game.info.colors[2]);
});

test("Amazons highlights the moving queen and shows chess-sized dots for both landings and shots", () => {
  const game = openGame({ game: "amazons" });
  const board = boardPresenter("amazons").prepare(game.info);
  const [from, to] = game.selectLabels(0, [], ["d1", "d2"]);
  const start = game.view(0);
  for (const selected of [[from], [from, to]]) {
    const enabled = game.actions(0, selected).vertices;
    const position = { ...start, pieces: game.preview(0, selected) ?? start.pieces };
    const { instances } = board.frame({ position, selected, enabled }, 0);
    const marks = instances.filter(item => item.overlay && !item.graphic);
    const dots = marks.filter(item => item.mesh === "circle");
    assert.equal(dots.length, enabled.length);
    assert.ok(dots.every(dot => dot.axes[0][0] === .148 * board.layout.spacing));
    const tile = board.base.find(item => item.vertex === selected.at(-1));
    const color = selected.length === 1 ? "#afdc82" : "#429660";
    assert.deepEqual(marks.filter(item => item.mesh !== "circle"), [{ ...tile, color, overlay: true }]);
  }
});

test("Chess colors the selected tile according to its shade and keeps keyboard focus separate", () => {
  for (const variant of ["standard", "hexagonal"] as const) {
    const game = openGame(variant === "hexagonal" ? { game: "chess", variant, size: 6 } : { game: "chess", variant });
    const { tiling, vertices } = game.info.board;
    assert.equal(tiling?.shape, variant === "standard" ? "square" : "hexagon");
    assert.equal(tiling?.shades.length, vertices.length);
    const board = boardPresenter(game.info.id).prepare(game.info);
    const shades = new Map<string, string>();
    for (const id of game.actions(0).vertices) {
      const tile = board.base.find(item => item.vertex === id)!;
      const view = { position: game.view(0), enabled: [], selected: [id] };
      const frame = board.frame(view, 0);
      const marks = frame.instances.filter(item => item.overlay && !item.graphic);
      assert.equal(marks.length, 1);
      const [mark] = marks;
      assert.deepEqual(mark, { ...tile, color: mark.color, overlay: true });
      assert.notEqual(mark.color, tile.color);
      shades.set(tile.color, mark.color);
      const focused = board.frame({ ...view, focus: id }, 0);
      assert.ok(focused.instances.some(item => item.mesh === "ring"));
      assert.ok(focused.instances.some(item => item.color === mark.color));
    }
    assert.equal(new Set(shades.values()).size, variant === "standard" ? 2 : 3);
  }
});

test("Chess marks a capture with four corners around a 1.05-square circle and an empty target with a dot", () => {
  const game = openGame({ game: "chess", fen: "4k3/8/8/3p4/4P3/8/8/4K3 w - - 0 2" });
  const board = boardPresenter(game.info.id).prepare(game.info);
  const selected = game.selectLabels(0, [], ["e4"]);
  const enabled = game.actions(0, selected).vertices;
  const frame = board.frame({ position: game.view(0), enabled, selected }, 0);
  const markers = frame.instances.filter(item => item.overlay && !item.graphic).map(item => {
    const id = board.layout.points.findIndex(([x, y]) => x === item.at[0] && y === item.at[1]);
    return [game.info.board.vertices[id].label, item.mesh];
  });
  assert.deepEqual(markers, [["e4", "box"], ["d5", "squareCorners"], ["e5", "circle"]]);
  const dot = frame.instances.find(item => item.mesh === "circle")!;
  assert.equal(dot.axes[0][0], .148 * board.layout.spacing);
  assert.equal(dot.axes[1][1], dot.axes[0][0]);
  const capture = frame.instances.find(item => item.mesh === "squareCorners")!;
  assert.equal(capture.axes[0][0], board.layout.spacing / 2);
  assert.equal(capture.axes[1][1], board.layout.spacing / 2);
  const corners = new Set<string>();
  const mesh = boardMeshes.squareCorners;
  for (let i = 0; i < mesh.length; i += 8) {
    const x = mesh[i], y = mesh[i + 1];
    assert.ok(Math.abs(x) <= 1 && Math.abs(y) <= 1);
    if (Math.abs(x * y) === 1) corners.add(`${x},${y}`);
    else assert.ok(Math.abs(Math.hypot(x, y) - 1.05) < 1e-6);
  }
  assert.equal(corners.size, 4);
});

test("Chess and Chess960 clear selection highlights after castling", () => {
  for (const variant of ["standard", "chess960"] as const) {
    const rights = variant === "standard" ? "K" : "H";
    const game = openGame({ game: "chess", variant, fen: `4k3/8/8/8/8/8/8/4K2R w ${rights} - 0 1` });
    const board = boardPresenter(game.info.id).prepare(game.info);
    const selections = game.selectLabels(0, [], ["e1", variant === "standard" ? "g1" : "h1"]);
    const head = game.branch(0, [...selections, game.actions(0).finish]);
    const view = { position: game.view(head), enabled: game.actions(head).vertices, selected: [] };
    assert.equal(game.describe(head).label, "O-O");
    assert.ok(!board.frame(view, 0).instances.some(instance => instance.overlay && !instance.graphic), variant);
  }
});

test("Hex draws two goal borders per color and shows keyboard focus without marking legal cells", () => {
  const game = openGame({ game: "hex" });
  const board = boardPresenter("hex").prepare(game.info);
  const borders = board.base.filter(instance => instance.overlay);
  for (const color of game.info.colors) {
    assert.equal(borders.filter(border => border.color === color).length, 2);
  }
  const view = { position: game.view(0), enabled: game.actions(0).vertices, selected: [] };
  assert.ok(view.enabled.length > 0);
  assert.deepEqual(board.frame(view, 0).instances, []);
  const focused = board.frame({ ...view, focus: view.enabled[0] }, 0);
  assert.deepEqual(focused.instances.map(instance => instance.mesh), ["ring"]);
});

test("empty intersections remain selectable without vertex dots or legal move markers", () => {
  const configs: GameRequest[] = [{ game: "gomoku" }, { game: "quantum-go" }, { game: "dots" }];
  for (const config of configs) {
    const game = openGame(config);
    const id = game.info.id;
    const board = boardPresenter(id).prepare(game.info);
    const enabled = game.actions(0).vertices;
    const frame = board.frame({ position: game.view(0), enabled, selected: [] }, 0);
    assert.ok(board.base.every(instance => instance.vertex === undefined), id);
    assert.ok(frame.instances.every(instance => instance.onlyPick), id);
    assert.deepEqual(frame.instances.map(instance => instance.vertex), board.layout.points.map((_, i) => i), id);
  }
});

test("Gomoku and Quantum Go switch ordinary stones between billboards and spheres", () => {
  const games: GameRequest[] = [{ game: "gomoku", variant: "freestyle" }, { game: "quantum-go" }];
  for (const config of games) {
    const game = openGame(config);
    const presenter = boardPresenter(game.info.id);
    const board = presenter.prepare(game.info);
    const node = game.branch(0, [0, game.actions(0).finish]);
    const view = { position: game.view(node), enabled: [], selected: [] };
    const display = new Map([[presenter.displayChoices![0], 1]]);
    const disc = board.frame(view, 0).instances.find(item => item.vertex === 0);
    const sphere = board.frame({ ...view, display }, 0).instances.find(item => item.vertex === 0);
    assert.equal(disc?.mesh, "circle");
    assert.equal(disc?.billboardDepth, .42 * board.layout.spacing);
    assert.equal(sphere?.mesh, "sphere");
    assert.deepEqual(sphere?.at, disc?.at);
  }
});

test("Go territory marks owned empty regions by stone color and leaves the picking targets intact", () => {
  const graph = gridBoard(5, 1);
  const games: GameRequest[] = [
    { game: "go", rules: { ...standardGo(5, graph), scoreRule: "stone" } },
    { game: "quantum-go", board: graph },
  ];
  for (const config of games) {
    const game = openGame(config);
    const presenter = boardPresenter(game.info.id);
    const board = presenter.prepare(game.info);
    const first = game.branch(0, [1, game.actions(0).finish]);
    const next = game.branch(first, [3, game.actions(first).finish]);
    const view = { position: game.view(next), enabled: [], selected: [] };
    const display = new Map([[presenter.displayChoices![1], 1]]);
    const original = board.frame(view, 0).instances;
    const marked = board.frame({ ...view, display }, 0).instances;
    const control = [[1, 1], null, null, null, [0, 1]] as const;
    assert.deepEqual(board.frame({ ...view, display, control }, 0).instances, marked, "territory takes priority over conflicting estimates");
    assert.deepEqual(marked.filter(item => !item.overlay), original);
    const squares = marked.filter(item => item.overlay);
    assert.deepEqual(squares.map(item => item.color), ["#888", game.info.colors[0], "#888", game.info.colors[1]]);
    assert.deepEqual(squares.map(item => board.layout.points.indexOf(item.at)), [0, 0, 4, 4]);
    assert.ok(squares.every(item => item.mesh === "quad" && item.billboardDepth !== undefined));
  }
});

test("Quantum Go anchors the disc, number and resolution ring together until the stone resolves", () => {
  const game = openGame({ game: "quantum-go", board: compileClegBoard("rectB(3, 3);") });
  const presenter = boardPresenter(game.info.id);
  const board = presenter.prepare(game.info);
  const spheres = new Map([[presenter.displayChoices![0], 1]]);
  const first = game.branch(0, [0, 8, 9]);
  const pending = game.branch(first, [1, 9]);
  const territory = (node: number) => {
    const view = game.view(node);
    assert.equal(view.game, "quantum-go");
    return view.details.territory;
  };
  assert.deepEqual(territory(first), [0, 1, 1, 1, 1, 1, 1, 1, 0]);
  assert.deepEqual(territory(pending), Array(9).fill(0), "the new stone already borders the region during resolution");
  const render = (node: number, selected: number[] = [], display?: typeof spheres) => board.frame({
    position: game.view(node), enabled: game.actions(node).vertices, selected, display,
  }, 0);
  const frame = render(pending);
  const at = board.layout.points[0];
  assert.deepEqual(frame.anchors[0], at);
  const here = (item: { at: Vec3 }) => item.at.every((v, i) => v === at[i]);
  const layers = frame.instances.filter(here);
  assert.deepEqual(render(pending, [], spheres).instances.filter(here), layers);
  assert.ok(layers.some(item => item.mesh === "circle" && item.vertex === 0));
  assert.ok(layers.some(item => item.graphic === "1"));
  assert.ok(layers.some(item => item.mesh === "ring"));
  assert.ok(layers.every(item => item.billboardDepth === .37 * board.layout.spacing));
  const next = game.branch(pending, [0, 9]);
  assert.equal(render(next).instances.find(item => item.vertex === 0)?.mesh, "circle");
  const resolved = render(next, [], spheres);
  assert.equal(resolved.instances.find(item => item.vertex === 0)?.mesh, "sphere");
  assert.ok(resolved.instances.every(item => item.billboardDepth === undefined));
  assert.equal(render(next, [0]).instances.find(item => item.mesh === "ring")?.billboardDepth, 0);
});

test("Go uses the same stone geometry and picking targets across embeddings", () => {
  const grid = gridBoard(9, 9);
  const marked = 40;
  const scene = (embed: (position: readonly number[], id: number) => readonly number[]) => {
    const board = { ...grid, vertices: grid.vertices.map((vertex, id) => ({ ...vertex, position: embed(vertex.position, id) })) };
    const game = openGame({ game: "go", rules: standardGo(9, board) });
    const head = game.branch(0, [marked, game.actions(0).finish]);
    const presenter = boardPresenter(game.info.id);
    const prepared = presenter.prepare(game.info);
    const { layout, base } = prepared;
    const input = { position: game.view(head), enabled: [], selected: [] };
    const billboard = prepared.frame(input, 0);
    const stone = billboard.instances.filter(item => item.vertex === marked);
    const radius = .42 * layout.spacing;
    assert.deepEqual(stone.map(item => [item.color, item.axes[0][0]]), [["#333", radius], [game.info.colors[0], .95 * radius]]);
    assert.ok(stone.every(item => item.mesh === "circle" && item.billboardDepth === radius));
    assert.deepEqual(billboard.anchors[marked], layout.points[marked]);
    const view = { ...input, display: new Map([[presenter.displayChoices![0], 1]]) };
    const state = prepared.frame(view, 0);
    assert.deepEqual(state.anchors, billboard.anchors);
    assert.deepEqual(state.instances.filter(item => item.vertex !== marked), billboard.instances.filter(item => item.vertex !== marked));
    assert.ok(!state.instances.some(instance => instance.mesh === "ring"));
    const visible = [...base, ...state.instances].filter(instance => instance.vertex !== undefined && !instance.onlyPick);
    const targets = state.instances.filter(instance => instance.onlyPick);
    assert.deepEqual(targets.map(target => target.vertex), layout.points.map((_, id) => id).filter(id => id !== marked));
    for (const marker of visible) {
      const id = marker.vertex;
      assert.ok(typeof id === "number");
      assert.equal(marker.mesh, "sphere");
      assert.deepEqual(marker.at, layout.points[id]);
      assert.equal(marker.axes[0][0], (id === marked ? .41 : .09) * layout.spacing);
    }
    for (const target of targets) {
      const id = target.vertex;
      assert.ok(typeof id === "number");
      assert.equal(target.mesh, "pickSphere");
      assert.deepEqual(target.at, layout.points[id]);
    }
    assert.deepEqual(prepared.frame({ ...view, enabled: [0] }, 0), state);
    for (const mark of [{ selected: [marked] }, { focus: marked }]) {
      const markedFrame = prepared.frame({ ...view, ...mark }, 0);
      const rings = markedFrame.instances.filter(instance => instance.mesh === "ring");
      assert.equal(rings.length, 1);
      assert.deepEqual(rings[0].at, layout.points[marked]);
      assert.equal(rings[0].billboardDepth, 0);
    }
    return { base, ...state, visibleVertices: visible.map(marker => marker.vertex) };
  };
  const gridScene = scene(position => position);
  assert.deepEqual(gridScene.visibleVertices, [20, 24, marked, 56, 60]);
  assert.deepEqual(scene(position => [...position, 0]), gridScene);
  const raised = scene((position, id) => [...position, id === marked ? .5 : 0]);
  assert.deepEqual(raised.visibleVertices, [marked]);
  assert.ok(raised.anchors[marked][2] > raised.anchors[marked - 1][2]);
});

test("Go and Quantum Go billboard rings on every projection, Dots and Boxes only on spatial ones", () => {
  for (let i = 2; i < boardMeshes.ring.length; i += 8) assert.equal(boardMeshes.ring[i], 0);
  const board = compileClegBoard("cublatB(3, 3, 3);");
  const games: GameRequest[] = [
    { game: "go", rules: standardGo(3, board) },
    { game: "quantum-go", board },
    { game: "dots", board, faces: selectClegFaces(board, "(all quad)", 0) },
  ];
  for (const config of games) {
    const game = openGame(config);
    const { prepare } = boardPresenter(game.info.id);
    const spatial = prepare(game.info);
    const flat = prepare(game.info, [[1, 0, 0], [0, 1, 0], [1, 1, 0]]);
    for (const mark of [{ selected: [0] }, { selected: [], focus: 0 }, { selected: [0], focus: 0 }]) {
      const view = { position: game.view(0), enabled: [], ...mark };
      for (const prepared of [spatial, flat]) {
        const rings = prepared.frame(view, 0).instances.filter(item => item.mesh === "ring");
        assert.equal(rings.length, 1);
        assert.ok(rings[0].overlay);
        const billboard = config.game !== "dots" || prepared === spatial;
        assert.equal(rings[0].billboardDepth, billboard ? 0 : undefined);
        if (billboard) assert.deepEqual(rings[0].at, prepared.layout.points[0]);
      }
    }
  }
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
  assert.ok(frame.instances.every(instance => instance.onlyPick));
  assert.deepEqual(frame.instances.find(instance => instance.vertex === ninth && instance.onlyPick)?.at, frame.anchors[ninth]);
});

test("Checkers marks the next jumped disc and its landing separately throughout a double jump", () => {
  const squares = Array<number>(64).fill(0);
  squares[9] = 1;
  squares[18] = squares[36] = -1;
  const game = new GameTree(checkersRules({ setup: squares }));
  const board = boardPresenter("checkers").prepare(game.info);
  const { points, spacing } = board.layout;
  for (const [selected, target, landing] of [[[9], 18, 27], [[9, 27], 36, 45]] as const) {
    const position = { ...game.view(0), pieces: game.preview(0, selected)! };
    const enabled = game.actions(0, selected).vertices;
    assert.deepEqual(enabled, [landing]);
    const { instances } = board.frame({ position, enabled, selected }, 0);
    const locations = (mesh: string) => instances.filter(item => item.mesh === mesh).map(item => item.at.slice(0, 2));
    assert.deepEqual(locations("box"), [points[selected.at(-1)!].slice(0, 2)]);
    assert.deepEqual(locations("ring"), []);
    assert.deepEqual(locations("squareCorners"), [points[target].slice(0, 2)]);
    assert.deepEqual(locations("circle"), [points[landing].slice(0, 2)]);
    assert.equal(instances.find(item => item.mesh === "circle")!.axes[0][0], .148 * spacing);
  }
});

test("Othello presenters animate disc flips independently for each board surface", () => {
  const game = openGame({ game: "othello" });
  const present = boardPresenter(game.info.id).prepare;
  const board = present(game.info), preview = present(game.info);
  const from = game.view(0), enabled = game.actions(0).vertices;
  const dots = board.frame({ position: from, enabled, selected: [] }, 0).instances.filter(item => item.mesh === "circle");
  assert.equal(dots.length, enabled.length);
  assert.ok(dots.every(dot => dot.axes[0][0] === .148 * board.layout.spacing));
  const move = enabled[0];
  const selection = board.frame({ position: from, enabled: [], selected: [move] }, 0);
  assert.deepEqual(selection.instances.filter(item => item.overlay).map(item => [item.mesh, item.vertex]), [["box", move]]);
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
