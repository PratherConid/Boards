import { rectangularDimensions } from "../../../core/grid.js";
import { tileMoveMarks } from "../../../web/board/highlights.js";
import { lift, shape } from "../../../web/board/primitives.js";
import type { BoardPresenter, PrepareBoard } from "../../../web/board/scene.js";
import { hexTiles, lightSquare, squareTiles } from "../../../web/board/surfaces.js";
import { vertexScene } from "../../../web/board/vertex-scene.js";
import { chessPiece, chessPieceGraphics } from "./piece-meshes.js";

const hexPalette = ["#eadbb9", "#a5b3a1", "#738b78"];
const selectionPalette = ["#afdc82", "#79bd73", "#429660"];

const prepare: PrepareBoard = info => {
  const hexagonal = !rectangularDimensions(info.board);
  const hexagonalCellColor = (id: number) => {
    const [x, y] = info.board.vertices[id].position;
    const q = Math.round(2 * x / Math.sqrt(3));
    const r = Math.round(y - q / 2);
    return (15 + q - r) % 3;
  };
  const board = hexagonal
    ? hexTiles(info, "flat", info.board.vertices.map((_, id) => hexPalette[hexagonalCellColor(id)]))
    : squareTiles(info.board);
  const marks = tileMoveMarks(board.layout, hexagonal ? .49 : .48);
  const selectedTile = (id: number) => {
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
      ...marks,
      selection: view.selected.map(selectedTile),
      showLegal: view.selected.length > 0,
      occupiedMarker: hexagonal ? "highlight" : "squareCorners",
    }),
  };
};

export const boardPresenter: BoardPresenter = { prepare };
