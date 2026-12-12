import { tileMoveMarks } from "../../../web/board/highlights.js";
import type { BoardPresenter, PrepareBoard } from "../../../web/board/scene.js";
import { disc } from "../../../web/board/pieces.js";
import { squareTiles } from "../../../web/board/surfaces.js";
import { vertexScene } from "../../../web/board/vertex-scene.js";

const crown = "\u2726";

const prepare: PrepareBoard = info => {
  const board = squareTiles(info.board);
  const marks = tileMoveMarks(board.layout);
  return {
    ...board,
    graphics: [crown],
    frame: view => vertexScene(board.layout, view, (at, id, piece) => piece
      ? disc(at, id, board.layout.spacing, info.colors[piece.color],
        { glyph: piece.kind === "king-disc" ? crown : undefined, ink: "#d8a954" })
      : [], {
        ...marks,
        selection: view.selected.slice(-1).map(id => board.highlight(id, "#429660")),
        showLegal: view.selected.length > 0,
        occupiedMarker: "squareCorners",
      }),
  };
};

export const boardPresenter: BoardPresenter = { prepare };
