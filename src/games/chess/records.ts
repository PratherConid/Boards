import type { RecordFormat } from "../record-format.js";
import { importPgn } from "./pgn.js";
import { canExportPgn, exportPgn } from "./pgn-export.js";

export const pgnFormat: RecordFormat = {
  extension: "pgn",
  read: importPgn,
  export: {
    label: "Export PGN",
    canWrite: game => canExportPgn(game.config),
    write: exportPgn,
  },
};
