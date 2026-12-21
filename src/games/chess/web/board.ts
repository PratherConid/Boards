import { lift, shape } from "../../../web/board/primitives.js";
import { displayOption, type BoardBitmap, type BoardInfo, type BoardPresenter, type DisplayPreferences } from "../../../web/board/scene.js";
import { chineseChessBoard } from "./chinese-chess-board.js";
import { chessArtworkSize } from "./piece-artwork.generated.js";
import { pieceBoard } from "./piece-board.js";
import { chessModel, chessPieceGraphics } from "./piece-meshes.js";

const opaqueStop = .25, transparentStop = .89;

function checkGlow(extent: number): BoardBitmap {
  const size = chessArtworkSize;
  const pixels = new Uint8ClampedArray(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const distance = Math.hypot(2 * x / (size - 1) - 1, 2 * y / (size - 1) - 1) / extent;
      const offset = (y * size + x) * 4;
      // Red darkens from 255 to 231 in the opaque core, then fades out.
      pixels[offset] = 255 - 24 * Math.min(distance / opaqueStop, 1);
      pixels[offset + 3] = 255 * (transparentStop - distance) / (transparentStop - opaqueStop);
    }
  }
  return { size, pixels };
}

// Measure to the corner on squares. Elsewhere fade out at the edge of a disc.
const squareGlow = checkGlow(Math.SQRT2);
const roundGlow = checkGlow(1 / transparentStop);

const pieces = pieceBoard({
  graphics: [...chessPieceGraphics, ..."ABCDEFGHIJKLMNOPQRSTUVWXYZ", squareGlow, roundGlow],
  model: chessModel,
  selection: view => view.selected,
  positionHighlight({ points, spacing }, surface) {
    const billboard = typeof surface === "object";
    const radius = (surface === "square" ? .5 : transparentStop / Math.SQRT2) * spacing;
    const graphic = surface === "square" ? squareGlow : roundGlow;
    // Stay between the tile and the prism, or just behind the billboard face.
    const billboardDepth = billboard ? surface.billboardDepth - .002 * spacing : undefined;
    return id => ({
      ...shape("quad", billboard ? points[id] : lift(points[id], .002 * spacing), radius, radius, radius, "#fff"),
      graphic, billboardDepth, overlay: "translucent",
    });
  },
});

const graph = { label: "Graph", prepare: pieces.graph, editableProjection: true };
const graphOnly = { label: "Board style", options: [graph] };
const rectangle = {
  label: "Board style",
  options: [
    { label: "Chess", prepare: pieces.tiles },
    { label: "Chinese chess", prepare: (info: BoardInfo) => pieces.intersections(info, chineseChessBoard(info)) },
    graph,
  ],
};

export function boardPresenter(info: BoardInfo, preferences: DisplayPreferences): BoardPresenter {
  const choice = info.metadata?.rectangle ? rectangle : graphOnly;
  return { ...displayOption(preferences, choice), displayChoices: [choice] };
}
