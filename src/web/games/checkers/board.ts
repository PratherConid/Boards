import type { BoardPresenter } from "../../board/scene.js";
import { disc } from "../shared/pieces.js";
import { squareTiles } from "../shared/surfaces.js";
import { vertexScene } from "../shared/vertex-scene.js";

const crown = "\u2726";

export const presentCheckers: BoardPresenter = info => {
  const board = squareTiles(info.board);
  return {
    ...board,
    glyphs: [crown],
    frame: view => vertexScene(board.layout, view, (at, id, piece) => piece
      ? disc(at, id, board.layout.spacing, info.colors[piece.color],
        { glyph: piece.kind === "king-disc" ? crown : undefined, ink: "#d8a954" })
      : [], { ringRadius: .48 }),
  };
};
