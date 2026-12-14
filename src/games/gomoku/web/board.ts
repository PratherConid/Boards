import { flatRing, selectionMarks } from "../../../web/board/highlights.js";
import type { BoardPresenter, PrepareBoard } from "../../../web/board/scene.js";
import { graphStone } from "../../../web/board/pieces.js";
import { graphEdges } from "../../../web/board/surfaces.js";
import { intersectionScene } from "../../../web/board/vertex-scene.js";
import { goBoardBackground } from "../../go/web/theme.js";

const prepare: PrepareBoard = (info, projection) => {
  const board = graphEdges(info.board, projection);
  const highlight = flatRing(board.layout);
  const s = board.layout.spacing;
  return {
    ...board,
    backgroundColor: goBoardBackground,
    frame: view => intersectionScene(board.layout, view, selectionMarks(view, highlight), (at, id, piece) => piece
      ? [graphStone(at, id, s, info.colors[piece.color])] : []),
  };
};

export const boardPresenter: BoardPresenter = { prepare, editableProjection: () => true };
