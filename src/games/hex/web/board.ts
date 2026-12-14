import { scale, type Point, type Vec3 } from "../../../web/board/geometry.js";
import { flatRing, selectionMarks } from "../../../web/board/highlights.js";
import type { BoardLayout } from "../../../web/board/layout.js";
import { outlinePrism } from "../../../web/board/meshes.js";
import { lift, shape } from "../../../web/board/primitives.js";
import type { BoardInfo, BoardInstance, BoardPresenter, PrepareBoard } from "../../../web/board/scene.js";
import { hexTiles } from "../../../web/board/surfaces.js";
import { vertexScene } from "../../../web/board/vertex-scene.js";

// Trace one side in units of cell spacing, with +x along the side and +y outward.
// The colors meet at a hex vertex at the acute corner and split an edge at the obtuse one.
function goalBorder(size: number): Float32Array {
  const radius = 1 / Math.sqrt(3);
  function contour(offset: number): Point[] {
    const path: Point[] = [[-.5 - offset, radius * (.5 + offset)]];
    for (let i = 0; i < size; i++) {
      path.push([i, radius * (1 + 2 * offset)]);
      if (i + 1 < size) path.push([i + .5, radius * (.5 + 2 * offset)]);
    }
    path.push([size - .75 + offset / 2, radius * (.75 + 1.5 * offset)]);
    return path;
  }
  return outlinePrism([...contour(.008), ...contour(.105).reverse()]);
}

function goalBorders(info: BoardInfo, { points, spacing }: BoardLayout): BoardInstance[] {
  const size = Math.sqrt(points.length);
  const mesh = goalBorder(size);
  const borders: BoardInstance[] = [];
  for (const { vertices, color } of info.markers ?? []) {
    // Use the row and column directions even when both ends are the same cell.
    const direction: Vec3 = color === 0 ? [1, 0, 0] : [.5, Math.sqrt(3) / 2, 0];
    for (const [start, sign] of [[vertices[0], 1], [vertices[2 * size - 1], -1]]) {
      const along = scale(direction, sign);
      const outward = scale([-along[1], along[0], 0], color === 0 ? -1 : 1);
      borders.push({
        mesh, color: info.colors[color], overlay: true, at: lift(points[start], -.075 * spacing),
        axes: [scale(along, spacing), scale(outward, spacing), [0, 0, .075 * spacing]],
      });
    }
  }
  return borders;
}

const prepare: PrepareBoard = info => {
  const board = hexTiles(info.board, "point");
  const highlight = flatRing(board.layout);
  const s = board.layout.spacing;
  return {
    ...board,
    base: [...board.base, ...goalBorders(info, board.layout)],
    frame: view => vertexScene(board.layout, view, (at, id, piece) => piece
      ? [shape("sphere", lift(at, .17 * s), .35 * s, .35 * s, .17 * s, info.colors[piece.color], id)]
      : [], { ...selectionMarks(view, highlight), showLegal: false }),
  };
};

export const boardPresenter: BoardPresenter = { prepare };
