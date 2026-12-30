import { gameRecordHeader, openGame } from "../catalog.js";
import type { RecordFormat } from "../record-format.js";
import { goBoard, standardGoOptions } from "./config.js";
import { importSgf } from "./sgf.js";
import { canExportSgf, exportSgf } from "./sgf-export.js";

export const clegFormat: RecordFormat = {
  extension: "cleg",
  read(source, title) {
    const game = openGame({ game: "go", rules: {
      ...standardGoOptions(), ...goBoard(source),
    } });
    return { ...gameRecordHeader(game, title, 0), tree: game.record() };
  },
};

export const sgfFormat: RecordFormat = {
  extension: "sgf",
  read: importSgf,
  export: { label: "Export SGF", canWrite: canExportSgf, write: exportSgf },
};
