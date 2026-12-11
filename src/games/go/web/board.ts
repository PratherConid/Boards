import { rectangularDimensions, type BoardGraph } from "../../../core/board.js";
import { shape } from "../../../web/board/primitives.js";
import type { BoardPresenter, PrepareBoard } from "../../../web/board/scene.js";
import { graphStone, intersectionTarget } from "../../../web/board/pieces.js";
import { graphEdges } from "../../../web/board/surfaces.js";
import { vertexScene } from "../../../web/board/vertex-scene.js";

const prepare: PrepareBoard = (info, projection) => {
  const board = graphEdges(info.board, { vertexDots: false, projection });
  const stars = starPoints(info.board);
  const { spacing } = board.layout;
  const hoshiRadius = .09 * spacing;
  return {
    ...board,
    backgroundColor: "#e5b24c",
    frame: view => vertexScene(board.layout, view, (at, id, piece) => {
      if (piece) return [graphStone(at, id, spacing, info.colors[piece.color])];
      const target = intersectionTarget(at, id, spacing);
      return stars.has(id)
        ? [shape("sphere", at, hoshiRadius, hoshiRadius, hoshiRadius, "#594932", id), target]
        : [target];
    }, { ringLift: 0, showLegal: false }),
  };
};

export const boardPresenter: BoardPresenter = { prepare, editableProjection: true };

function starPoints(board: BoardGraph): ReadonlySet<number> {
  const points = new Set<number>();
  const width = Math.sqrt(board.vertices.length);
  if (![9, 13, 19].includes(width) || board.edges.length !== 2 * width * (width - 1)
      || rectangularDimensions(board)?.[0] !== width) return points;
  const border = width === 9 ? 2 : 3, middle = (width - 1) / 2;
  for (const x of [border, middle, width - 1 - border]) {
    for (const y of [border, middle, width - 1 - border]) {
      if (width < 19 && (x === middle) !== (y === middle)) continue;
      points.add(y * width + x);
    }
  }
  return points;
}
