import { outlinePrism } from "../../../web/board/meshes.js";
import type { BoardInfo, BoardPresenter } from "../../../web/board/scene.js";
import { pieceBoard } from "../../chess/web/piece-board.js";
import { chessPiece } from "../../chess/web/piece-meshes.js";

const queens = [chessPiece("queen", 0), chessPiece("queen", 1)];
const cross = {
  body: outlinePrism([
    [-.68, -.46], [-.46, -.68], [0, -.22],
    [.46, -.68], [.68, -.46], [.22, 0],
    [.68, .46], [.46, .68], [0, .22],
    [-.46, .68], [-.68, .46], [-.22, 0],
  ]),
};

const pieces = pieceBoard({
  graphics: queens.map(queen => queen.top),
  model: piece => piece.kind === "arrow" ? cross : queens[piece.color],
  selection: view => view.selected.filter(id => view.position.pieces[id]),
  describePiece: piece => piece.kind === "arrow" ? "blocked by an arrow" : undefined,
});

export function boardPresenter({ board }: BoardInfo): BoardPresenter {
  return board.tiling ? { prepare: pieces.tiles } : { prepare: pieces.graph, editableProjection: true };
}
