import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { projectRoot } from "../project-paths.js";
import { readCheckpoint } from "./checkpoint.js";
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

/** Install private files under models/<game>/<name>.onnx. A client can
 * select a known name, but that name is never interpreted as a path. */
export function loadModels(directory = process.env.BOARDS_MODEL_DIR ?? join(projectRoot, "models")): ModelLibrary {
  const models = new Map<string, Checkpoint[]>();
  if (!directory) return models;
  for (const folder of entries(directory)) {
    if (!folder.isDirectory() || !/^[a-z][a-z0-9-]*$/.test(folder.name)) continue;
    const path = join(directory, folder.name);
    const files: Checkpoint[] = [];
    for (const file of entries(path)) {
      if (!file.isFile() || !file.name.toLowerCase().endsWith(".onnx")) continue;
      try {
        const model = readCheckpoint(readFileSync(join(path, file.name)), file.name);
        if (model.game !== folder.name) throw new Error(`Expected a ${folder.name} model, found ${model.game}.`);
        if (!files.some(current => current.id === model.id)) files.push(model);
      } catch (error) {
        console.warn(`Skipping AI model ${folder.name}/${file.name}: ${(error as Error).message}`);
      }
    }
    if (files.length) models.set(folder.name, files);
  }
  return models;
}
