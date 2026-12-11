import { readFile, writeFile } from "node:fs/promises";
import { basename, extname } from "node:path";
import { withNodeClegFonts } from "../../../terminal/cleg-files.js";
import { restoreGame, type SavedGame } from "../../catalog.js";
import { convertGoes } from "../goes-record.js";
import { clegFormat } from "../records.js";

const [, , input, output] = process.argv;
if (!input || !output) throw new Error("Usage: npm run import:goes -- input.json-or-cleg output.json");
const data = await readFile(input, "utf8");
const extension = extname(input);
const title = basename(input, extension).replace(/[_-]+/g, " ");

const saved = await withNodeClegFonts<SavedGame>(() => {
  if (extension.toLowerCase() === ".cleg") {
    return clegFormat.read(data, title);
  }
  return convertGoes(JSON.parse(data), title);
});
restoreGame(saved);
await writeFile(output, JSON.stringify(saved, null, 2) + "\n", { flag: "wx" });
console.log(`Wrote ${output}`);
