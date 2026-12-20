import type { BoardGraph } from "../../../core/board.js";
import { rectangularDimensions } from "../../../core/grid.js";
import { flatRing, selectionMarks } from "../../../web/board/highlights.js";
import { shape } from "../../../web/board/primitives.js";
import type { BoardPresenter, PrepareBoard } from "../../../web/board/scene.js";
import { graphEdges } from "../../../web/board/surfaces.js";
import { intersectionScene } from "../../../web/board/vertex-scene.js";
import { centerInfo, centerRenderer } from "./ownership.js";
import { goBoardBackground, stoneDisplay, stoneRenderer } from "./theme.js";

const prepare: PrepareBoard = (info, projection) => {
  const board = graphEdges(info.board, projection);
  const highlight = flatRing(board.layout, { billboardDepth: 0 });
  const stars = starPoints(info.board);
  const { spacing } = board.layout;
  const hoshiRadius = .09 * spacing;
  return {
    ...board,
    backgroundColor: goBoardBackground,
    describePiece: piece => `Color ${piece.color + 1} stone`,
    frame(view) {
      const drawStone = stoneRenderer(view, spacing);
      const drawCenter = centerRenderer(view, spacing, info.colors);
      return intersectionScene(board.layout, view, selectionMarks(view, highlight), (at, id, piece) => {
        if (piece) return drawStone(at, id, info.colors[piece.color]);
        const center = drawCenter(at, id);
        if (center.length || !stars.has(id)) return center;
        return [shape("sphere", at, hoshiRadius, hoshiRadius, hoshiRadius, "#594932", id)];
      });
    },
  };
};

export const boardPresenter: BoardPresenter = { prepare, displayChoices: [stoneDisplay, centerInfo], editableProjection: () => true };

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
