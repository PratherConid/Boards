import { readFile } from "node:fs/promises";
import { uniformIndex } from "../core/chance.js";
import { compileClegBoard, withClegFonts } from "../core/cleg/index.js";

export async function terminalClegBoard(argument: string) {
  const source = /\.cleg$/i.test(argument) ? await readFile(argument, "utf8") : argument;
  const seed = uniformIndex(2 ** 32);
  return withNodeClegFonts(() => compileClegBoard(source, seed));
}

export function withNodeClegFonts<T>(run: () => T): Promise<T> {
  return withClegFonts(run, async font => {
    const bytes = await readFile(new URL(`../../../public/fonts/cleg/${font}.ttf`, import.meta.url));
    return Uint8Array.from(bytes).buffer;
  });
}
