import { pgnFormat } from "../games/chess/records.js";
import { clegFormat, sgfFormat, tryReadGoesRecord } from "../games/go/records.js";
import { switchClock } from "./clock.js";
import { MatchSession, type MatchSnapshot } from "./session.js";

const extensionOf = (filename: string) => /\.([a-z]+)$/i.exec(filename)?.[1].toLowerCase();
const formats = new Map([pgnFormat, sgfFormat, clegFormat].map(format => [format.extension, format]));

export function matchFileAccept(): string {
  return [".json", ...Array.from(formats.keys(), extension => `.${extension}`), "application/json"].join(",");
}

export function readMatchFile(filename: string, source: string): MatchSession {
  const extension = extensionOf(filename) ?? "";
  const format = formats.get(extension);
  const basename = format || extension === "json" ? filename.slice(0, -extension.length - 1) : filename;
  const title = basename.replace(/[_-]+/g, " ");
  if (format) {
    const record = format.read(source, title);
    return new MatchSession(record.config, record.title, record);
  }
  const raw: unknown = JSON.parse(source);
  const converted = tryReadGoesRecord(raw, title);
  if (converted) return new MatchSession(converted.config, title, converted);
  const saved = raw as MatchSnapshot;
  if (saved?.version !== 1 || typeof saved.title !== "string") throw new Error("Unknown game record format.");
  return new MatchSession(saved.config, saved.title, saved);
}

export function matchExportFormats(session: MatchSession) {
  return Array.from(formats.values()).flatMap(format => format.export?.canWrite(session.game, session.config)
    ? [{ extension: format.extension, label: format.export.label }] : []);
}

export function writeMatchFile(filename: string, match: MatchSession, options?: {
  players?: readonly (string | null)[];
  pauseClockAt?: number;
}): string {
  const exporter = formats.get(extensionOf(filename) ?? "")?.export;
  if (exporter) return exporter.write(match.game, match.header(), options?.players);
  const snapshot = match.snapshot();
  const clock = snapshot.clock && options?.pauseClockAt !== undefined
    ? switchClock(snapshot.clock, null, options.pauseClockAt) : snapshot.clock;
  return JSON.stringify({ ...snapshot, clock }, null, 2) + "\n";
}
