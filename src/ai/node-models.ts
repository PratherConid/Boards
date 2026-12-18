import { readFileSync } from "node:fs";
import { basename, join, relative } from "node:path";
import { projectRoot } from "../project-paths.js";
import { readCheckpoint } from "./checkpoint.js";
import { ModelIndex, type ModelLibrary } from "./model-library.js";
import { regularFiles } from "./node-files.js";

/** Group private checkpoints by the game declared in their ONNX metadata.
 * Only the filename and content ID identify a model to clients. */
export function loadModels(directory = process.env.BOARDS_MODEL_DIR ?? join(projectRoot, "models")): ModelLibrary {
  const index = new ModelIndex();
  if (!directory) return index.byGame;
  for (const path of regularFiles(directory)) {
    if (!path.toLowerCase().endsWith(".onnx")) continue;
    try {
      index.add(readCheckpoint(readFileSync(path), basename(path)));
    } catch (error) {
      console.warn(`Skipping AI model ${relative(directory, path)}: ${(error as Error).message}`);
    }
  }
  return index.byGame;
}
