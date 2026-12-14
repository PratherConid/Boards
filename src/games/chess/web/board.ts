import { pieceBoard } from "./piece-board.js";
import { chessPiece, chessPieceGraphics } from "./piece-meshes.js";

export const boardPresenter = pieceBoard({
  graphics: chessPieceGraphics,
  model: piece => chessPiece(piece.kind, piece.color),
  selection: view => view.selected,
});
