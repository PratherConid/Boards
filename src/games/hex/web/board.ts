import { lift, shape } from "../../../web/board/primitives.js";
import type { BoardPresenter, PrepareBoard } from "../../../web/board/scene.js";
import { hexTiles } from "../../../web/board/surfaces.js";
import { ringMarks, vertexScene } from "../../../web/board/vertex-scene.js";

const prepare: PrepareBoard = info => {
  const board = hexTiles(info, "point");
  const s = board.layout.spacing;
  return {
    ...board,
    frame: view => vertexScene(board.layout, view, (at, id, piece) => piece
      ? [shape("sphere", lift(at, .17 * s), .35 * s, .35 * s, .17 * s, info.colors[piece.color], id)]
      : [], ringMarks(board.layout, view)),
  };
};

export const boardPresenter: BoardPresenter = { prepare };
