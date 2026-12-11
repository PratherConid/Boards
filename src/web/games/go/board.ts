import { rectangularDimensions, type BoardGraph } from "../../../core/board.js";
import { shape } from "../../board/primitives.js";
import type { BoardPresenter } from "../../board/scene.js";
import { graphStone, intersectionTarget } from "../shared/pieces.js";
import { graphEdges } from "../shared/surfaces.js";
import { vertexScene } from "../shared/vertex-scene.js";

export const presentGo: BoardPresenter = (info, projection) => {
  const board = graphEdges(info.board, { vertexDots: false, projection });
  const stars = starPoints(info.board);
  const { spacing } = board.layout;
  return {
    ...board,
    backgroundColor: "#e5b24c",
    frame: view => vertexScene(board.layout, view, (at, id, piece) => {
      if (piece) return [graphStone(at, id, spacing, info.colors[piece.color])];
      const radius = (stars.has(id) ? .09 : .06) * spacing;
      return [
        shape("sphere", at, radius, radius, radius, "#594932", id),
        intersectionTarget(at, id, spacing),
      ];
    }, { ringLift: 0, showLegal: false }),
  };
};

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
