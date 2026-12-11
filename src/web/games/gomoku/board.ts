import type { BoardPresenter } from "../../board/scene.js";
import { graphStone, intersectionTarget } from "../shared/pieces.js";
import { graphEdges } from "../shared/surfaces.js";
import { vertexScene } from "../shared/vertex-scene.js";

export const presentGomoku: BoardPresenter = (info, projection) => {
  const board = graphEdges(info.board, { projection });
  const s = board.layout.spacing;
  return {
    ...board,
    frame: view => vertexScene(board.layout, view, (at, id, piece) => [
      piece ? graphStone(at, id, s, info.colors[piece.color]) : intersectionTarget(at, id, s),
    ]),
  };
};
