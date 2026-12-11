import { importPgn } from "../games/chess/pgn.js";
import { canExportPgn, exportPgn } from "../games/chess/pgn-export.js";
import { standardGo } from "../games/go/config.js";
import { goesBoard } from "../games/go/goes-import.js";
import { convertGoes, goesData } from "../games/go/goes-record.js";
import { importSgf } from "../games/go/sgf.js";
import { canExportSgf, exportSgf } from "../games/go/sgf-export.js";
import { switchClock } from "./clock.js";
import { MatchSession, type MatchSnapshot } from "./session.js";

const extensionOf = (filename: string) => /\.([a-z]+)$/i.exec(filename)?.[1].toLowerCase();

export function readMatchFile(filename: string, source: string): MatchSession {
  const extension = extensionOf(filename);
  const title = filename.replace(/\.(?:json|cleg|pgn|sgf)$/i, "").replace(/[_-]+/g, " ");
  if (extension === "cleg") return new MatchSession({ game: "go", rules: standardGo(9, goesBoard(source)) }, title);
  if (extension === "pgn" || extension === "sgf") {
    const record = extension === "pgn" ? importPgn(source, title) : importSgf(source, title);
    return new MatchSession(record.config, record.title, record);
  }
  const raw: unknown = JSON.parse(source);
  if (goesData(raw)) {
    const converted = convertGoes(raw, title);
    return new MatchSession(converted.config, title, converted);
  }
  const saved = raw as MatchSnapshot;
  if (saved?.version !== 1 || typeof saved.title !== "string") throw new Error("Unknown game record format.");
  return new MatchSession(saved.config, saved.title, saved);
}

export function matchExportFormats(session: MatchSession) {
  return { pgn: canExportPgn(session.config), sgf: canExportSgf(session.game, session.config) };
}

export function writeMatchFile(filename: string, match: MatchSession, options?: {
  players?: readonly (string | null)[];
  pauseClockAt?: number;
}): string {
  const extension = extensionOf(filename);
  if (extension === "pgn") return exportPgn(match.game, match.header(), options?.players);
  if (extension === "sgf") return exportSgf(match.game, match.header(), options?.players);
  const snapshot = match.snapshot();
  const clock = snapshot.clock && options?.pauseClockAt !== undefined
    ? switchClock(snapshot.clock, null, options.pauseClockAt) : snapshot.clock;
  return JSON.stringify({ ...snapshot, clock }, null, 2) + "\n";
}
