import { installGtp } from "../src/games/go/gtp/installation.js";
import { EngineRegistry } from "../src/server/external-engines/registry.js";

/** A fixed-rules engine needs no network, extensions or search controls. */
export const plainGtp = {
  gtp_list_commands: ["protocol_version", "boardsize", "clear_board", "komi", "play", "genmove"],
  rules: { ko: ["situational"], scoring: "area", suicide: false },
  board_sizes: [9, 13, 19],
};

export const tunableGtp = {
  ...plainGtp,
  "gnu-go-level": true,
  "gnu-go-monte-carlo": true,
  "gnu-go-mc-games-per-level": true,
};

export const extendedGtp = {
  gtp_list_commands: [...plainGtp.gtp_list_commands, "rectangular_boardsize", "set_position", "kata-set-rules", "kata-set-param"],
  kata_set_params: ["maxVisits", "maxTime"],
  rules: { ...plainGtp.rules, ko: ["simple", "positional", "situational"] },
  board_sizes: { min: 2, max: 19 },
  komi: { min: -400, max: 400, step: 0.5 },
};

// A tiny stand-in for an installed process. Exercise actual pipes and process
// termination on every platform without bundling a binary or neural weights.
const script = String.raw`
let occupied, visits;
require("node:readline").createInterface({ input: process.stdin }).on("line", line => {
  if (!line) return process.stdout.write("\r\n");
  const [id, cmd, a, b] = line.split(" ");
  if (cmd === "hold") return;
  if (process.argv[1] === "plain" && !${JSON.stringify(plainGtp.gtp_list_commands)}.includes(cmd)) {
    return process.stdout.write("?" + id + " unsupported\r\n\r\n");
  }
  if (cmd === "clear_board") occupied = false;
  if (cmd === "play" && b === "D4") occupied = true;
  if (cmd === "kata-set-param" && a === "maxVisits") visits = Number(b);
  if (cmd === "genmove" && visits === 1) process.exit(1);
  if (cmd === "kata-analyze" || cmd.endsWith("_analyze")) {
    const snapshot = n => "info move D4 visits 2 scoreStdev 3 prior 0.1 pv D4 pass rootInfo visits " + n +
      " winrate 0.6 scoreLead -2.5\r\n";
    process.stdout.write("=" + id + "\r\n" + snapshot(1));
    if (cmd === "kata-analyze") {
      setTimeout(() => process.stdout.write(snapshot(visits)), 20);
    } else process.stdout.write(snapshot(visits) + "play " + (cmd === "kata-search_analyze" ? "pass" : "E5") + "\r\n\r\n");
    return;
  }
  const answer = cmd === "protocol_version" ? "2" : cmd === "genmove" ? (occupied ? "pass" : "D4") : "";
  process.stdout.write("=" + id + " " + answer + "\r\n\r\n");
});`;

export const launch = (cwd: string, mode = "extended") => ({ cwd, executable: process.execPath, args: ["-e", script, mode] });

export function registryAt(path: string, capabilities: unknown = extendedGtp) {
  return new EngineRegistry([
    installGtp({
      info: { id: "plain", name: "Plain" },
      launch: () => launch(path, "plain"),
    }, plainGtp),
    installGtp({
      info: { id: "tunable", name: "Tunable" },
      launch: () => launch(path, "plain"),
    }, tunableGtp),
    installGtp({
      info: { id: "cpu", name: "CPU", models: [{ id: "test", name: "Test" }] },
      launch: () => launch(path),
    }, capabilities),
  ]);
}
