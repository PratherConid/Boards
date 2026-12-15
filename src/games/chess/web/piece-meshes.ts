import type { PieceView } from "../../../core/rules.js";
import type { BoardBitmap } from "../../../web/board/scene.js";
import { outlinePrism } from "../../../web/board/meshes.js";
import { chessArtwork, chessArtworkSize } from "./piece-artwork.generated.js";

function bitmap(encoded: string): BoardBitmap {
  const size = chessArtworkSize;
  const pixels = new Uint8ClampedArray(size * size * 4);
  const runs = atob(encoded);
  let offset = 0;
  for (let i = 0; i < runs.length; i += 5) {
    const end = offset + 4 * runs.charCodeAt(i);
    const red = runs.charCodeAt(i + 1), green = runs.charCodeAt(i + 2);
    const blue = runs.charCodeAt(i + 3), opacity = runs.charCodeAt(i + 4);
    while (offset < end) {
      pixels[offset++] = red;
      pixels[offset++] = green;
      pixels[offset++] = blue;
      pixels[offset++] = opacity;
    }
  }
  if (offset !== pixels.length) throw new Error("Invalid Chess artwork size.");
  return { size, pixels };
}

function piece({ outlines, runs }: typeof chessArtwork[keyof typeof chessArtwork][number]) {
  const prisms = outlines.map(outlinePrism);
  const body = new Float32Array(prisms.reduce((size, prism) => size + prism.length, 0));
  let offset = 0;
  for (const prism of prisms) {
    body.set(prism, offset);
    offset += prism.length;
  }
  return { body, top: bitmap(runs) };
}

const pieces = new Map(Object.entries(chessArtwork).map(([kind, colors]) => [kind, colors.map(piece)]));
export const chessPieceGraphics = [...pieces.values()].flatMap(colors => colors.map(({ top }) => top));

/** FEN symbols also identify built-in Xiangqi pieces. Use a lettered disk only for custom types. */
export function chessModel({ kind, color, symbol }: PieceView) {
  if (symbol && !pieces.has(kind)) return { glyph: symbol, ink: color ? "#fff" : "#1e2022" };
  return chessPiece(kind, color);
}

export function chessPiece(kind: string, color: number): ReturnType<typeof piece> {
  const model = pieces.get(kind)?.[color];
  if (!model) throw new Error(`Unknown Chess piece: ${kind} (${color})`);
  return model;
}
