import { lift, shape } from "../../board/primitives.js";
import type { BoardPresenter } from "../../board/scene.js";
import { hexTiles } from "../shared/surfaces.js";
import { vertexScene } from "../shared/vertex-scene.js";

export const presentHex: BoardPresenter = info => {
  const board = hexTiles(info, "point");
  const s = board.layout.spacing;
  return {
    ...board,
    frame: view => vertexScene(board.layout, view, (at, id, piece) => piece
      ? [shape("sphere", lift(at, .17 * s), .35 * s, .35 * s, .17 * s, info.colors[piece.color], id)]
      : []),
  };
};
