import { readFile } from "node:fs/promises";
import { withClegFonts } from "../core/cleg/index.js";

export function withNodeClegFonts<T>(run: () => T): Promise<T> {
  return withClegFonts(run, async font => {
    const bytes = await readFile(new URL(`../../../public/fonts/cleg/${font}.ttf`, import.meta.url));
    return Uint8Array.from(bytes).buffer;
  });
}
