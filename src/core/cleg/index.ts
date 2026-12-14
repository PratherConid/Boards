import { BoardBuilder } from "#engine";
import { channel } from "../../engine/transport.js";
import type { EmbeddedGraph, VertexIndex } from "../board.js";
import { clegFontNames, type ClegFontName } from "./font-names.js";

const builder = new BoardBuilder();
const request = channel(builder);

class FontRequired extends Error {
  constructor(readonly font: ClegFontName) { super(`Cleg needs the font '${font}'.`); }
}

/** Compile through the same Rust engine in Node and the browser. */
export function compileClegBoard(source: string, seed: number | null = 0): EmbeddedGraph {
  // JSON would silently encode a nonfinite seed as the missing-seed sentinel.
  if (seed !== null && (!Number.isInteger(seed) || seed < 0 || seed >= 2 ** 32)) {
    throw new Error("A Cleg board seed must be an unsigned 32-bit integer.");
  }
  const result = request<EmbeddedGraph | { font: string }>({ op: "cleg", source, seed });
  if ("font" in result) {
    const name = clegFontNames.find(font => font === result.font);
    if (!name) throw new Error(`Unknown Cleg font '${result.font}'. Choose ${clegFontNames.join(", ")}.`);
    throw new FontRequired(name);
  }
  return result;
}

export function selectClegFaces(
  board: EmbeddedGraph, source: string, seed: number,
): readonly (readonly VertexIndex[])[] {
  return request({ op: "clegFaces", board: { vertices: board.vertices, edges: board.edges }, source, seed });
}

/** Retry the same program and seed once the host supplies the missing font. */
export async function withClegFonts<T>(run: () => T, readFont: (font: ClegFontName) => Promise<ArrayBuffer>): Promise<T> {
  for (;;) {
    try { return run(); }
    catch (error) {
      if (!(error instanceof FontRequired)) throw error;
      const bytes = new Uint8Array(await readFont(error.font));
      builder.registerFont(error.font, bytes);
    }
  }
}
