import { flatRing, selectionMarks } from "../../../web/board/highlights.js";
import { lift, shape } from "../../../web/board/primitives.js";
import type { BoardPresenter, PrepareBoard } from "../../../web/board/scene.js";
import { graphStone, intersectionTarget } from "../../../web/board/pieces.js";
import { graphEdges } from "../../../web/board/surfaces.js";
import { intersectionScene } from "../../../web/board/vertex-scene.js";

const sectorColors = [[.15, .16, .16], [.98, .96, .91]] as const;

const prepare: PrepareBoard = (info, projection) => {
  const board = graphEdges(info.board, projection);
  const highlight = flatRing(board.layout);
  const s = board.layout.spacing;
  return {
    ...board,
    describePiece(piece) {
      if (!piece.proportions) return undefined;
      const [black, white] = piece.proportions;
      return `black ${Math.round(black * 100)}%, white ${Math.round(white * 100)}%`;
    },
    frame: view => intersectionScene(board.layout, view, selectionMarks(view, highlight), (at, id, piece) => {
      if (!piece) return [];
      const color = info.colors[piece.color];
      if (!piece.proportions) return [graphStone(at, id, s, color)];
      const center = lift(at, .080 * s);
      return [
        { ...shape("disc", center, .41 * s, .41 * s, .08 * s, color, id),
          sectors: { fractions: piece.proportions, colors: sectorColors } },
        { ...shape("ring", lift(center, .076 * s), .42 * s, .42 * s, .19 * s, "#647c70", id), overlay: true },
        intersectionTarget(at, id, s),
      ];
    }),
  };
};

export const boardPresenter: BoardPresenter = { prepare, editableProjection: true };
