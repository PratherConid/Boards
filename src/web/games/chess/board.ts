import { hexagonalBoard, hexagonalCellColor } from "../../../games/chess/hexagonal.js";
import type { BoardPresenter } from "../../board/scene.js";
import { disc } from "../shared/pieces.js";
import { hexTiles, squareTiles } from "../shared/surfaces.js";
import { vertexScene } from "../shared/vertex-scene.js";

const glyphs: Readonly<Record<string, string>> = {
  king: "\u265a", queen: "\u265b", rook: "\u265c", bishop: "\u265d", knight: "\u265e", pawn: "\u265f",
};
const tilePalette = ["#eadbb9", "#a5b3a1", "#738b78"];

export const presentChess: BoardPresenter = info => {
  const hexagonal = info.board === hexagonalBoard;
  const board = hexagonal
    ? hexTiles(info, "flat", info.board.vertices.map((_, id) => tilePalette[hexagonalCellColor(id)]))
    : squareTiles(info.board);
  return {
    ...board,
    glyphs: Object.values(glyphs),
    frame: view => vertexScene(board.layout, view, (at, id, piece) => piece
      ? disc(at, id, board.layout.spacing, info.colors[piece.color], {
        radius: hexagonal ? .40 : .37, glyph: glyphs[piece.kind], ink: piece.color === 0 ? "#303139" : "#fff8e4",
      }) : [], { ringRadius: hexagonal ? .49 : .48, showLegal: view.selected.length > 0 }),
  };
};
