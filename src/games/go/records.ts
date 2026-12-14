import { compileClegBoard } from "../../core/cleg/index.js";
import { gameRecordHeader, prepareGame, type SavedGame } from "../catalog.js";
import type { RecordFormat } from "../record-format.js";
import { standardGo } from "./config.js";
import { convertGoes, goesData } from "./goes-record.js";
import { importSgf } from "./sgf.js";
import { canExportSgf, exportSgf } from "./sgf-export.js";

export const clegFormat: RecordFormat = {
  extension: "cleg",
  read(source, title) {
    const { game, config } = prepareGame({ game: "go", rules: standardGo(9, compileClegBoard(source)) });
    return { ...gameRecordHeader(game, config, title, 0), tree: game.record() };
  },
};

export const sgfFormat: RecordFormat = {
  extension: "sgf",
  read: importSgf,
  export: { label: "Export SGF", canWrite: canExportSgf, write: exportSgf },
};

export function tryReadGoesRecord(value: unknown, title: string): SavedGame | undefined {
  return goesData(value) ? convertGoes(value, title) : undefined;
}
