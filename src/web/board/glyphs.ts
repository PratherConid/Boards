import type { BoardInstance } from "./scene.js";

export type GlyphRect = readonly [number, number, number, number];

export function boardGlyphAtlas(
  gl: WebGL2RenderingContext, texture: WebGLTexture, instances: readonly BoardInstance[], declared: readonly string[],
) {
  const glyphs = new Set(declared);
  for (const instance of instances) if (instance.glyph) glyphs.add(instance.glyph);
  const cell = 64, columns = Math.max(1, Math.min(16, glyphs.size)), rows = Math.max(1, Math.ceil(glyphs.size / columns));
  const atlas = document.createElement("canvas");
  atlas.width = columns * cell;
  atlas.height = rows * cell;
  const paint = atlas.getContext("2d");
  const rects = new Map<string, GlyphRect>();
  if (!paint) return rects;
  paint.fillStyle = "#fff";
  paint.textAlign = "center";
  paint.textBaseline = "middle";
  for (const [index, glyph] of [...glyphs].entries()) {
    const x = index % columns * cell, y = Math.floor(index / columns) * cell;
    paint.font = /^\w+$/u.test(glyph) ? "600 44px system-ui" : '55px "Segoe UI Symbol", "DejaVu Sans", serif';
    paint.fillText(glyph, x + cell / 2, y + cell / 2, cell - 6);
    rects.set(glyph, [(x + .5) / atlas.width, (y + .5) / atlas.height, (cell - 1) / atlas.width, (cell - 1) / atlas.height]);
  }
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, atlas);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  return rects;
}
