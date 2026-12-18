import { installUci } from "../src/games/chess/uci/installation.js";
import { EngineRegistry } from "../src/server/external-engines/registry.js";

export const extendedUci = {
  uci_options: {
    UCI_Chess960: true,
    "Skill Level": { min: 0, max: 20, default: 20 },
    MultiPV: { min: 1, max: 3, default: 1 },
  },
  evaluation: ["score", "depth", "nodes", "pv"],
};

// A real pipe with a banner, one handshake and multiple independent turns.
// Low skill deliberately plays a move outside its top two variations.
const script = String.raw`
let initialized = false, ready = false, position, skill, lines;
console.log("Example engine");
require("node:readline").createInterface({ input: process.stdin }).on("line", line => {
  if (line === "uci" && !initialized) {
    initialized = true;
    console.log("option name Skill\tLevel type spin default 20 min 0 max 20");
    console.log("option name MultiPV type spin default 1 min 1 max 256");
    console.log("option name UCI_Chess960 type check default false");
    console.log("uciok");
  } else if (line.startsWith("setoption name Skill Level value ")) skill = Number(line.split(" ").at(-1));
  else if (line.startsWith("setoption name MultiPV value ")) lines = Number(line.split(" ").at(-1));
  else if (line === "setoption name UCI_Chess960 value false") return;
  else if (line === "ucinewgame") position = undefined;
  else if (line === "isready" && initialized && !position) { ready = true; console.log("readyok"); }
  else if (ready && line.startsWith("position fen ")) position = line;
  else if (position && /^go (?:(?:nodes|depth) \d+ )?movetime \d+$/.test(line)) {
    ready = false;
    console.log("info string private diagnostic score cp invalid pv invalid");
    if (position.endsWith(" moves d2d4")) return console.log("bestmove d7d5");
    console.log("info\tdepth 6 multipv 1 score cp +34 nodes 123");
    console.log("info depth 6 pv e2e4 e7e5 multipv 1");
    if (lines > 1) console.log("info depth 6 multipv 2 score mate -3 nodes 130 pv g1f3");
    console.log("bestmove\t" + (skill === 0 ? "d2d4" : "e2e4") + " ponder g8f6");
  } else process.exit(1);
});`;

export function uciRegistry(cwd: string, capabilities: unknown = extendedUci) {
  return new EngineRegistry([installUci({
    info: { id: "example", name: "Example" },
    launch: () => ({ executable: process.execPath, cwd, args: ["-e", script] }),
  }, capabilities)]);
}
