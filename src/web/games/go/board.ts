import type { BoardGraph } from "../../../core/board.js";
import { rectangularDimensions } from "../../board/layout.js";
import type { BoardPresenter } from "../../board/scene.js";
import { graphStone } from "../shared/pieces.js";
import { graphEdges } from "../shared/surfaces.js";
import { vertexScene } from "../shared/vertex-scene.js";

export const presentGo: BoardPresenter = info => {
  const board = graphEdges(info.board, { vertexDots: false });
  const stars = starPoints(info.board);
  return {
    ...board,
    frame: view => vertexScene(board.layout, view, (at, id, piece) => {
      const color = piece ? info.colors[piece.color] : stars.has(id) ? "#9e9588" : "#bcb6aa";
      return [graphStone(at, id, board.layout.spacing, color)];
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
