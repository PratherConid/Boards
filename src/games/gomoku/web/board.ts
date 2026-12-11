import type { BoardPresenter, PrepareBoard } from "../../../web/board/scene.js";
import { graphStone, intersectionTarget } from "../../../web/board/pieces.js";
import { graphEdges } from "../../../web/board/surfaces.js";
import { vertexScene } from "../../../web/board/vertex-scene.js";

const prepare: PrepareBoard = (info, projection) => {
  const board = graphEdges(info.board, { projection });
  const s = board.layout.spacing;
  return {
    ...board,
    frame: view => vertexScene(board.layout, view, (at, id, piece) => [
      piece ? graphStone(at, id, s, info.colors[piece.color]) : intersectionTarget(at, id, s),
    ]),
  };
};

export const boardPresenter: BoardPresenter = { prepare, editableProjection: true };
