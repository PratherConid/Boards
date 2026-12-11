import type { ClegFontName } from "./font-names.js";
import { ClegFontRequired, loadFont } from "./runtime/glyphRaster.js";

/** Retries an evaluation with the same seed after its host loads a requested font. */
export async function withClegFonts<T>(run: () => T, readFont: (font: ClegFontName) => Promise<ArrayBuffer>): Promise<T> {
  for (;;) {
    try { return run(); }
    catch (error) {
      if (!(error instanceof ClegFontRequired)) throw error;
      loadFont(error.font, await readFont(error.font));
    }
  }
}
