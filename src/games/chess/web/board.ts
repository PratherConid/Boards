import { hexagonalBoard, hexagonalCellColor } from "../hexagonal.js";
import { lift, shape } from "../../../web/board/primitives.js";
import type { BoardPresenter, PrepareBoard } from "../../../web/board/scene.js";
import { hexTiles, squareTiles } from "../../../web/board/surfaces.js";
import { vertexScene } from "../../../web/board/vertex-scene.js";
import { chessPiece, chessPieceGraphics } from "./piece-meshes.js";

const tilePalette = ["#eadbb9", "#a5b3a1", "#738b78"];

const prepare: PrepareBoard = info => {
  const hexagonal = info.board === hexagonalBoard;
  const board = hexagonal
    ? hexTiles(info, "flat", info.board.vertices.map((_, id) => tilePalette[hexagonalCellColor(id)]))
    : squareTiles(info.board);
  const { spacing } = board.layout;
  const radius = (hexagonal ? .47 : .45) * spacing;
  const halfThickness = .04 * spacing;
  return {
    ...board,
    graphics: chessPieceGraphics,
    frame: view => vertexScene(board.layout, view, (at, id, piece) => {
      if (!piece) return [];
      const { body, top } = chessPiece(piece.kind, piece.color);
      const center = lift(at, halfThickness + .006 * spacing);
      return [
        shape(body, center, radius, radius, halfThickness, info.colors[piece.color], id),
        { ...shape("quad", lift(center, halfThickness + .002 * spacing), radius, radius, halfThickness, "#fff"),
          graphic: top, overlay: true },
      ];
    }, { ringRadius: hexagonal ? .49 : .48, showLegal: view.selected.length > 0 }),
  };
};

export const boardPresenter: BoardPresenter = { prepare };
