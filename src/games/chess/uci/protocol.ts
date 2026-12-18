import type { EngineProcess } from "../../../server/external-engines/process.js";
import { UciAnalysis, type UciEvaluation, type UciResult } from "./analysis.js";
import { uciOptions, type Spin, type UciCapabilities } from "./capabilities.js";
import { uciMovePattern } from "./moves.js";
import { uciLimits } from "./settings.js";
import type { UciTurn } from "./turn.js";

type Stream = Pick<EngineProcess, "exchange" | "exchangeLines">;

function verifySpin(options: Map<string, string>, name: string, range?: Spin) {
  if (!range) return;
  const type = options.get(name.toLowerCase()) ?? "";
  const min = /\bmin\s+(-?\d+)\b/.exec(type);
  const max = /\bmax\s+(-?\d+)\b/.exec(type);
  if (!/^spin\b/.test(type) || !min || !max || Number(min[1]) > range.min || Number(max[1]) < range.max) {
    throw new Error(`The UCI engine does not support the configured ${name} range.`);
  }
}

/** Engines may print a banner before their ID. Keep diagnostics and paths
 * private. Only recognized options declared in the manifest can be used. */
export async function initializeUci(stream: Stream, caps: UciCapabilities) {
  const options = new Map<string, string>();
  const recognized = Object.values(uciOptions).map(name => name.toLowerCase());
  await stream.exchange("uci", text => {
    const line = text.trim();
    const match = /^option\s+name\s+(.+?)\s+type\s+(.+)$/i.exec(line);
    if (match) {
      const name = match[1].replace(/\s+/g, " ").toLowerCase();
      if (recognized.includes(name)) options.set(name, match[2].toLowerCase());
    }
    return line === "uciok";
  });
  if (caps.chess960 && !/^check\b/.test(options.get(uciOptions.chess960.toLowerCase()) ?? "")) {
    throw new Error("The UCI engine did not advertise UCI_Chess960.");
  }
  verifySpin(options, uciOptions.skillLevel, caps.skillLevel);
  verifySpin(options, uciOptions.multiPv, caps.multiPv);
}

function reset(turn: UciTurn, caps: UciCapabilities) {
  const commands: string[] = [];
  const set = (name: string, value: boolean | number) => commands.push(`setoption name ${name} value ${value}`);
  if (caps.chess960) set(uciOptions.chess960, turn.chess960);
  if (caps.skillLevel) set(uciOptions.skillLevel, turn.settings.skillLevel ?? caps.skillLevel.default);
  if (caps.multiPv) set(uciOptions.multiPv, turn.settings.multiPv ?? caps.multiPv.default);
  return [...commands, "ucinewgame", "isready"];
}

function go({ settings, stopAt }: UciTurn) {
  const { limit, budget } = settings;
  const allowed = limit === "movetime" ? budget : uciLimits.movetime.max;
  const left = Math.max(1, Math.floor((stopAt ?? Infinity) - Date.now()));
  const time = `movetime ${Math.min(allowed, left)}`;
  return limit === "movetime" ? `go ${time}` : `go ${limit} ${budget} ${time}`;
}

/** A warm process may last have searched a different match, seat or branch.
 * Reapply every declared option, reset the game and replay from its actual FEN. */
export async function searchUci(stream: Stream, caps: UciCapabilities, turn: UciTurn,
  progress?: (update: UciEvaluation) => void): Promise<UciResult> {
  await stream.exchangeLines(reset(turn, caps), line => line.trim() === "readyok");
  const position = "position fen " + turn.fen + (turn.moves.length ? " moves " + turn.moves.join(" ") : "");
  const analysis = new UciAnalysis(caps.evaluation, turn.settings.multiPv ?? caps.multiPv?.default ?? 1);
  let move = "";
  let nextUpdate = 0;
  await stream.exchangeLines([position, go(turn)], text => {
    const line = text.trim();
    if (/^bestmove(?:\s|$)/.test(line)) {
      move = line.split(/\s+/, 2)[1];
      if (!uciMovePattern.test(move)) throw new Error("The UCI engine did not return a playable move.");
      return true;
    }
    if (analysis.accept(line) && progress && turn.operation === "continuous" && Date.now() >= nextUpdate) {
      const report = analysis.snapshot();
      if (report) {
        progress(report);
        nextUpdate = Date.now() + 100;
      }
    }
    return false;
  });
  const evaluation = analysis.snapshot();
  return { move, ...(evaluation && { evaluation }) };
}
