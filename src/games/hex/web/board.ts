import { flatRing, selectionMarks } from "../../../web/board/highlights.js";
import { lift, shape } from "../../../web/board/primitives.js";
import type { BoardPresenter, PrepareBoard } from "../../../web/board/scene.js";
import { hexTiles } from "../../../web/board/surfaces.js";
import { vertexScene } from "../../../web/board/vertex-scene.js";

const prepare: PrepareBoard = info => {
  const board = hexTiles(info, "point");
  const highlight = flatRing(board.layout);
  const s = board.layout.spacing;
  return {
    ...board,
    frame: view => vertexScene(board.layout, view, (at, id, piece) => piece
      ? [shape("sphere", lift(at, .17 * s), .35 * s, .35 * s, .17 * s, info.colors[piece.color], id)]
      : [], selectionMarks(view, highlight)),
  };
};

export const boardPresenter: BoardPresenter = { prepare };
