import { readFileSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { prepareGame } from "../games/catalog.js";
import { readCheckpoint } from "./checkpoint.js";

/** Private runtime files for Node hosts. Never accept a path from a match
 * or a network request. Only advertise games with verified checkpoints. */
export function loadModels(directory = process.env.BOARDS_MODEL_DIR ?? join(homedir(), ".boards", "models")) {
  const models = new Map<string, object>();
  if (!directory) return models;
  let files;
  try {
    files = readdirSync(directory, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") console.warn("Cannot read AI model directory.", error);
    return models;
  }
  for (const file of files) {
    if (!file.isFile() || !/^[a-z][a-z0-9-]*\.json$/.test(file.name)) continue;
    try {
      const { config, game } = prepareGame({ game: file.name.slice(0, -5) });
      if (!game.info.modelEncoder) throw new Error("No neural evaluator for this game.");
      const source = readFileSync(join(directory, file.name), "utf8");
      models.set(config.game, readCheckpoint(source, config));
    } catch (error) {
      console.warn(`Skipping AI model ${file.name}. ${(error as Error).message}`);
    }
  }
  return models;
}
