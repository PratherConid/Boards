import type { EngineDirectories } from "../../../server/external-engines/directory.js";
import type { Manifest } from "../../../server/external-engines/discovery.js";
import type { Installation } from "../../../server/external-engines/registry.js";
import { Gtp } from "./protocol.js";
import type { GtpTurn } from "./turn.js";

// KataGo treats empty command-line values as removals. Disable optional writes
// and put its backend data (including OpenCL tuning) in the installation.
const overrides = [
  "homeDataDir=.", "logDir=", "logDirDated=", "logFile=", "openclTunerFile=", "autoAvoidRepeatDir=",
  "logAllGTPCommunication=false", "logSearchInfo=false", "allowResignation=false",
  "ponderingEnabled=false", "ignoreGTPAndForceKomi=",
].join(",");

export async function kataGoMove(gtp: Gtp, turn: GtpTurn) {
  if (await gtp.command("protocol_version") !== "2") throw new Error("KataGo requires GTP version 2.");
  const { width, height } = turn;
  const size = width === height ? `boardsize ${width}` : `rectangular_boardsize ${width} ${height}`;
  await gtp.command(size, detail => {
    const limit = /Board::MAX_LEN is (\d{1,6})\b/.exec(detail)?.[1];
    return `KataGo rejected the ${width}×${height} board.` +
      (limit ? ` This build supports sides up to ${limit}.` : " Check the board sizes supported by this build.");
  });
  await gtp.command("clear_board");
  const rules = {
    ko: turn.ko.toUpperCase(), scoring: "AREA", suicide: false,
    tax: "NONE", hasButton: false, whiteHandicapBonus: "0", friendlyPassOk: false,
  };
  await gtp.command("kata-set-rules " + JSON.stringify(rules));
  await gtp.command("komi " + turn.komi);
  if (turn.initial.length) await gtp.command("set_position " + turn.initial.join(" "));
  for (const move of turn.moves) await gtp.command("play " + move);
  await gtp.command("kata-set-param maxVisits " + turn.settings.visits);
  const remaining = turn.stopAt === undefined ? Infinity : (turn.stopAt - Date.now()) / 1000;
  const seconds = Math.min(60, Math.max(0.001, remaining));
  await gtp.command("kata-set-param maxTime " + seconds);
  return gtp.command("genmove " + turn.color);
}

export function kataGo(dirs: EngineDirectories, directory: string, manifest: Manifest): Installation {
  const { id, name } = manifest;
  const executable = dirs.file(directory, manifest.executable, "execute");
  const config = dirs.file(directory, manifest.config, "read");
  const files = dirs.models(manifest.models, filename => /\.(bin|txt)(\.gz)?$/i.test(filename));
  const models = Array.from(files.values(), ({ id, name }) => ({ id, name }));
  return {
    game: "go", algorithm: "gtp", info: { id, name, type: "katago", models },
    task(turn) {
      const model = files.get(turn.settings.modelId);
      if (!model) throw new Error("The selected KataGo model is unavailable.");
      return {
        key: JSON.stringify([turn.game, turn.settings.algorithm, id, model.id]),
        launch() {
          dirs.verify(executable, config, model);
          return { executable: executable.path, cwd: directory,
            args: ["gtp", "-model", model.path, "-config", config.path, "-override-config", overrides] };
        },
        run: process => kataGoMove(new Gtp(process), turn),
      };
    },
  };
}
