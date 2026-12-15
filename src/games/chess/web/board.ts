import { pieceBoard } from "./piece-board.js";
import { chessModel, chessPieceGraphics } from "./piece-meshes.js";

export const boardPresenter = pieceBoard({
  graphics: [...chessPieceGraphics, ..."ABCDEFGHIJKLMNOPQRSTUVWXYZ"],
  model: chessModel,
  selection: view => view.selected,
});
