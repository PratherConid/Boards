import { readFileSync, readdirSync } from "node:fs";
import { basename, join, relative } from "node:path";
import { projectRoot } from "../project-paths.js";
import { readCheckpoint } from "./checkpoint.js";
import { ModelIndex, type ModelLibrary } from "./model-library.js";

function entries(directory: string) {
  try {
    return readdirSync(directory, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name, "en"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") console.warn("Cannot read AI model directory.", error);
    return [];
  }
}

function* modelPaths(directory: string): Generator<string> {
  for (const entry of entries(directory)) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) yield* modelPaths(path);
    else if (entry.isFile() && entry.name.toLowerCase().endsWith(".onnx")) yield path;
  }
}

/** Group private checkpoints by the game declared in their ONNX metadata.
 * Only the filename and content ID identify a model to clients. */
export function loadModels(directory = process.env.BOARDS_MODEL_DIR ?? join(projectRoot, "models")): ModelLibrary {
  const index = new ModelIndex();
  if (!directory) return index.byGame;
  for (const path of modelPaths(directory)) {
    try {
      index.add(readCheckpoint(readFileSync(path), basename(path)));
    } catch (error) {
      console.warn(`Skipping AI model ${relative(directory, path)}: ${(error as Error).message}`);
    }
  }
  return index.byGame;
}
