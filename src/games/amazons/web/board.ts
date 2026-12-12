import { flatRing, selectionMarks } from "../../../web/board/highlights.js";
import type { BoardPresenter, PrepareBoard } from "../../../web/board/scene.js";
import { disc } from "../../../web/board/pieces.js";
import { squareTiles } from "../../../web/board/surfaces.js";
import { vertexScene } from "../../../web/board/vertex-scene.js";

const glyphs: Readonly<Record<string, string>> = { amazon: "\u265b", arrow: "\u00d7" };

const prepare: PrepareBoard = info => {
  const board = squareTiles(info.board);
  const highlight = flatRing(board.layout, { radius: .48 });
  return {
    ...board,
    graphics: Object.values(glyphs),
    describePiece: piece => piece.kind === "arrow" ? "blocked by an arrow" : undefined,
    frame: view => vertexScene(board.layout, view, (at, id, piece) => piece
      ? disc(at, id, board.layout.spacing, info.colors[piece.color], {
        glyph: glyphs[piece.kind], ink: piece.color === 0 && piece.kind !== "arrow" ? "#303139" : "#fff8e4",
      }) : [], selectionMarks(view, highlight)),
  };
};

export const boardPresenter: BoardPresenter = { prepare };
