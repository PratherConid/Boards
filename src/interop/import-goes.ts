import { readFile, writeFile } from "node:fs/promises";
import { basename, extname } from "node:path";
import { restoreGame, type SavedGame } from "../games/catalog.js";
import { standardGo } from "../games/go/config.js";
import { goesBoard } from "../games/go/goes-import.js";
import { convertGoes, goesData } from "../games/go/goes-record.js";

const [, , input, output, checkout = "../Goes"] = process.argv;
if (!input || !output) throw new Error("Usage: npm run import:goes -- input.json-or-cleg output.json [path-to-Goes]");
const data = await readFile(input, "utf8");
const extension = extname(input);
const title = basename(input, extension).replace(/[_-]+/g, " ");

async function board(program: string, seed: number | null) {
  try { return goesBoard(program); }
  catch {
    if (seed === null) throw new Error("The finished Goes game needs its original boardSeed to rebuild this board.");
    return (await import("./goes-compiler.js")).compileGoes(checkout, program, seed);
  }
}

let saved: SavedGame;
if (extension.toLowerCase() === ".cleg") {
  const graph = await board(data, 0);
  saved = { version: 1, title, config: { game: "go", rules: standardGo(9, graph) }, tree: { nodes: [] }, head: 0 };
} else {
  const decoded: unknown = JSON.parse(data);
  const source = goesData(decoded);
  if (!source) throw new Error("Expected a Goes game preset or finished game.");
  saved = convertGoes(decoded, title, await board(source.preset.boardDescr, source.seed ?? (source.record ? null : 0)));
}
restoreGame(saved);
await writeFile(output, JSON.stringify(saved, null, 2) + "\n", { flag: "wx" });
console.log(`Wrote ${output}`);
