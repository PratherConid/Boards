import type { BoardPresenter } from "../../board/scene.js";
import { disc } from "../shared/pieces.js";
import { squareTiles } from "../shared/surfaces.js";
import { vertexScene } from "../shared/vertex-scene.js";

const glyphs: Readonly<Record<string, string>> = { amazon: "\u265b", arrow: "\u00d7" };

export const presentAmazons: BoardPresenter = info => {
  const board = squareTiles(info.board);
  return {
    ...board,
    glyphs: Object.values(glyphs),
    describePiece: piece => piece.kind === "arrow" ? "blocked by an arrow" : undefined,
    frame: view => vertexScene(board.layout, view, (at, id, piece) => piece
      ? disc(at, id, board.layout.spacing, info.colors[piece.color], {
        glyph: glyphs[piece.kind], ink: piece.color === 0 && piece.kind !== "arrow" ? "#303139" : "#fff8e4",
      }) : [], { ringRadius: .48 }),
  };
};
