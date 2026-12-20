import { flatRing, selectionMarks } from "../../../web/board/highlights.js";
import type { BoardPresenter, PrepareBoard } from "../../../web/board/scene.js";
import { graphEdges } from "../../../web/board/surfaces.js";
import { intersectionScene } from "../../../web/board/vertex-scene.js";
import { goBoardBackground, stoneDisplay, stoneRenderer } from "../../go/web/theme.js";

const prepare: PrepareBoard = (info, projection) => {
  const board = graphEdges(info.board, projection);
  const highlight = flatRing(board.layout);
  return {
    ...board,
    backgroundColor: goBoardBackground,
    frame(view) {
      const drawStone = stoneRenderer(view, board.layout.spacing);
      return intersectionScene(board.layout, view, selectionMarks(view, highlight), (at, id, piece) =>
        piece ? drawStone(at, id, info.colors[piece.color]) : []);
    },
  };
};

export const boardPresenter: BoardPresenter = { prepare, displayChoices: [stoneDisplay], editableProjection: () => true };
