import type { BoardPresenter, PrepareBoard } from "../../../web/board/scene.js";
import { graphStone } from "../../../web/board/pieces.js";
import { graphEdges } from "../../../web/board/surfaces.js";
import { intersectionScene, ringMarks } from "../../../web/board/vertex-scene.js";

const prepare: PrepareBoard = (info, projection) => {
  const board = graphEdges(info.board, projection);
  const s = board.layout.spacing;
  return {
    ...board,
    frame: view => intersectionScene(board.layout, view, ringMarks(board.layout, view), (at, id, piece) => piece
      ? [graphStone(at, id, s, info.colors[piece.color])] : []),
  };
};

export const boardPresenter: BoardPresenter = { prepare, editableProjection: true };
