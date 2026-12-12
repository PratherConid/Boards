import { hexagonalBoard, hexagonalCellColor } from "../hexagonal.js";
import { lift, shape } from "../../../web/board/primitives.js";
import type { BoardPresenter, PrepareBoard } from "../../../web/board/scene.js";
import { hexTiles, lightSquare, squareTiles } from "../../../web/board/surfaces.js";
import { squareMoveMarks, vertexScene } from "../../../web/board/vertex-scene.js";
import { chessPiece, chessPieceGraphics } from "./piece-meshes.js";

const hexPalette = ["#eadbb9", "#a5b3a1", "#738b78"];
const selectionPalette = ["#afdc82", "#79bd73", "#429660"];

const prepare: PrepareBoard = info => {
  const hexagonal = info.board === hexagonalBoard;
  const board = hexagonal
    ? hexTiles(info, "flat", info.board.vertices.map((_, id) => hexPalette[hexagonalCellColor(id)]))
    : squareTiles(info.board);
  const highlight = (id: number) => {
    const tone = hexagonal ? hexagonalCellColor(id) : lightSquare(info.board, id) ? 0 : 2;
    return board.highlight(id, selectionPalette[tone]);
  };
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
    }, {
      ...squareMoveMarks,
      ...(hexagonal && { ringRadius: .49 }),
      selection: view.selected.map(highlight),
      showLegal: view.selected.length > 0,
      occupiedMarker: hexagonal ? "ring" : "squareCorners",
    }),
  };
};

export const boardPresenter: BoardPresenter = { prepare };
