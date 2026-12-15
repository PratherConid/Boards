import { pieceBoard } from "./piece-board.js";
import { chessPiece, chessPieceGraphics } from "./piece-meshes.js";

export const boardPresenter = pieceBoard({
  graphics: [...chessPieceGraphics, ..."ABCDEFGHIJKLMNOPQRSTUVWXYZ"],
  model: piece => piece.symbol
    ? { glyph: piece.symbol, ink: piece.color ? "#fff" : "#1e2022" }
    : chessPiece(piece.kind, piece.color),
  selection: view => view.selected,
});
