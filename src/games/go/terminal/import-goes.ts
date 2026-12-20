import { readFile, writeFile } from "node:fs/promises";
import { basename, extname } from "node:path";
import { outputPath } from "../../../project-paths.js";
import { withNodeClegFonts } from "../../../terminal/cleg-files.js";
import { MatchSession } from "../../../match/session.js";
import { convertGoes } from "../goes-record.js";
import { clegFormat } from "../records.js";

const [, , input, output] = process.argv;
if (!input || !output) throw new Error("Usage: npm run import:goes -- input.json-or-cleg output.json");
const data = await readFile(input, "utf8");
const extension = extname(input);
const title = basename(input, extension).replace(/[_-]+/g, " ");

const saved = await withNodeClegFonts(() => {
  if (extension.toLowerCase() === ".cleg") {
    return clegFormat.read(data, title);
  }
  return convertGoes(JSON.parse(data), title);
});
const snapshot = MatchSession.fromRecord(saved).snapshot();
await writeFile(outputPath(output), JSON.stringify(snapshot, null, 2) + "\n", { flag: "wx" });
console.log(`Wrote ${output}`);
