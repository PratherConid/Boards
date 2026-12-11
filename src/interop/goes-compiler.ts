import { existsSync, readFileSync } from "node:fs";
import { realpath } from "node:fs/promises";
import { registerHooks } from "node:module";
import { resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";
import type { GraphDefinition } from "../core/board.js";

interface GoesBoard {
  readonly emb: { readonly pos: readonly (readonly number[])[] };
  readonly adlist: readonly (readonly number[])[];
}

// Use the evaluator from a trusted local checkout only during an explicit import.
export async function compileGoes(root: string, source: string, seed: number): Promise<GraphDefinition> {
  const checkout = await realpath(root).catch(() => { throw new Error("Supply the path to a local Goes checkout."); });
  const withinCheckout = (file: string) => file.startsWith(checkout + sep);
  const url = (part: string) => pathToFileURL(resolve(checkout, part)).href;
  const hook = registerHooks({
    resolve(specifier, context, next) {
      if (context.parentURL?.startsWith("file:") && withinCheckout(fileURLToPath(context.parentURL))
          && (specifier.startsWith("./") || specifier.startsWith("../")) && specifier.endsWith(".js")) {
        const candidate = new URL(specifier.replace(/\.js$/, ".ts"), context.parentURL);
        if (withinCheckout(fileURLToPath(candidate)) && existsSync(candidate)) return { url: candidate.href, shortCircuit: true };
      }
      return next(specifier, context);
    },
    load(uri, context, next) {
      if (!uri.startsWith("file:") || !uri.endsWith(".ts") || !withinCheckout(fileURLToPath(uri))) return next(uri, context);
      const fileName = fileURLToPath(uri);
      const { outputText } = ts.transpileModule(readFileSync(fileName, "utf8"), {
        fileName, compilerOptions: { module: ts.ModuleKind.ES2022, target: ts.ScriptTarget.ES2022, preserveConstEnums: true },
      });
      return { format: "module", source: outputText, shortCircuit: true };
    },
  });
  try {
    const parser = await import(url("shared/clegParser.ts")) as { parseCleg(text: string): unknown };
    const evaluator = await import(url("shared/clegEval.ts")) as { buildBoardFromCleg(program: unknown, seed: number): GoesBoard };
    const fonts = await import(url("shared/glyphRaster.ts")) as { BUNDLED_FONT_NAMES: readonly string[]; loadFont(name: string, data: ArrayBuffer): void };
    for (const name of fonts.BUNDLED_FONT_NAMES) {
      const bytes = readFileSync(resolve(checkout, "public", "fonts", `${name}.ttf`));
      fonts.loadFont(name, new Uint8Array(bytes).buffer);
    }
    const board = evaluator.buildBoardFromCleg(parser.parseCleg(source), seed);
    const count = board.adlist.length;
    if (board.emb.pos.length !== count) throw new Error("The Goes board has mismatched positions and vertices.");
    return {
      vertices: board.emb.pos.map((position, index) => ({
        label: `V${index + 1}`,
        position: position.length ? [...position] : [Math.cos(index * 2 * Math.PI / count), Math.sin(index * 2 * Math.PI / count)],
      })),
      edges: board.adlist.flatMap((neighbors, first) =>
        neighbors.filter(second => second > first).map(second => [first, second] as const)),
    };
  } finally {
    hook.deregister();
  }
}
