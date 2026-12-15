import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { prepareGame } from "../games/catalog.js";
import { projectRoot } from "../project-paths.js";
import { checkpointReader } from "./checkpoint.js";
import type { Checkpoint } from "./evaluators.js";

export type ModelLibrary = ReadonlyMap<string, readonly Checkpoint[]>;

function entries(directory: string) {
  try {
    return readdirSync(directory, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name, "en"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") console.warn("Cannot read AI model directory.", error);
    return [];
  }
}

/** Install private files under models/<game>/<name>.json. A client can
 * select a known name, but that name is never interpreted as a path. */
export function loadModels(directory = process.env.BOARDS_MODEL_DIR ?? join(projectRoot, "models")): ModelLibrary {
  const models = new Map<string, Checkpoint[]>();
  if (!directory) return models;
  for (const folder of entries(directory)) {
    if (!folder.isDirectory() || !/^[a-z][a-z0-9-]*$/.test(folder.name)) continue;
    const path = join(directory, folder.name);
    const files: Checkpoint[] = [];
    let read: ReturnType<typeof checkpointReader> | undefined;
    for (const file of entries(path)) {
      if (!file.isFile() || !file.name.endsWith(".json")) continue;
      try {
        read ??= checkpointReader(prepareGame({ game: folder.name }).config);
        const contents = readFileSync(join(path, file.name), "utf8");
        files.push(read(contents, file.name));
      } catch (error) {
        console.warn(`Skipping AI model ${folder.name}/${file.name}: ${(error as Error).message}`);
      }
    }
    if (files.length) models.set(folder.name, files);
  }
  return models;
}
