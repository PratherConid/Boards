import type { BoardGraphic, BoardInstance } from "./scene.js";

export type AtlasRect = readonly [number, number, number, number];

export function boardArtworkAtlas(
  gl: WebGL2RenderingContext, texture: WebGLTexture, instances: readonly BoardInstance[], declared: readonly BoardGraphic[],
) {
  const artwork = new Set(declared);
  for (const instance of instances) if (instance.graphic) artwork.add(instance.graphic);
  const textSize = 64;
  // Small pieces need prefiltered strokes. Reserve one transparent texel
  // around each graphic even at the coarsest level to keep neighbors out.
  const levels = 3, padding = 2 ** levels;
  const largest = Math.max(textSize, ...Array.from(artwork, item => typeof item === "string" ? textSize : item.size));
  const cell = (Math.ceil(largest / padding) + 2) * padding;
  const columns = Math.max(1, Math.min(16, artwork.size)), rows = Math.max(1, Math.ceil(artwork.size / columns));
  const atlas = document.createElement("canvas");
  atlas.width = columns * cell;
  atlas.height = rows * cell;
  const paint = atlas.getContext("2d");
  const rects = new Map<BoardGraphic, AtlasRect>();
  if (!paint) return rects;
  paint.fillStyle = "#fff";
  paint.textAlign = "center";
  paint.textBaseline = "middle";
  for (const [index, graphic] of [...artwork].entries()) {
    const x = index % columns * cell + padding, y = Math.floor(index / columns) * cell + padding;
    const size = typeof graphic === "string" ? textSize : graphic.size;
    if (typeof graphic === "string") {
      paint.font = /^\w+$/u.test(graphic) ? "600 44px system-ui" : '55px "Segoe UI Symbol", "DejaVu Sans", serif';
      paint.fillText(graphic, x + size / 2, y + size / 2, size - 6);
    } else {
      paint.putImageData(new ImageData(graphic.pixels, size, size), x, y);
    }
    rects.set(graphic, [(x + .5) / atlas.width, (y + .5) / atlas.height, (size - 1) / atlas.width, (size - 1) / atlas.height]);
  }
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, atlas);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAX_LEVEL, levels);
  gl.generateMipmap(gl.TEXTURE_2D);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  return rects;
}
