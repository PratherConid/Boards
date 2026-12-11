import { compileClegBoard } from "../../core/cleg/index.js";
import type { SavedGame } from "../catalog.js";
import type { RecordFormat } from "../record-format.js";
import { standardGo } from "./config.js";
import { convertGoes, goesData } from "./goes-record.js";
import { importSgf } from "./sgf.js";
import { canExportSgf, exportSgf } from "./sgf-export.js";

export const clegFormat: RecordFormat = {
  extension: "cleg",
  read: (source, title) => ({
    version: 1, title, config: { game: "go", rules: standardGo(9, compileClegBoard(source)) }, tree: { nodes: [] }, head: 0,
  }),
};

export const sgfFormat: RecordFormat = {
  extension: "sgf",
  read: importSgf,
  export: { label: "Export SGF", canWrite: canExportSgf, write: exportSgf },
};

export function tryReadGoesRecord(value: unknown, title: string): SavedGame | undefined {
  return goesData(value) ? convertGoes(value, title) : undefined;
}
